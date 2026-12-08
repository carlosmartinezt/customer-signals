// Calls to outside services. No API keys: Salesforce, Gong, Slack, Notion and Linear go through
// the project's Replit connections (connectors proxy), and Claude goes through Replit AI Integrations.

import { sleep, type Json } from "./util.ts";

async function proxy(connector: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Json> {
  const url = "https://" + process.env.REPLIT_CONNECTORS_HOSTNAME + "/api/v2/proxy" + path;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        "X-Replit-Token": "repl " + process.env.REPL_IDENTITY,
        "Connector-Name": connector,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (res.ok) return text ? JSON.parse(text) : {};
    if ((res.status === 429 || res.status >= 500) && attempt < 6) {
      await sleep((Number(res.headers.get("retry-after")) || attempt * attempt) * 1000);
      continue;
    }
    throw new Error(`${connector} ${method} ${path.slice(0, 80)}: HTTP ${res.status} ${text.slice(0, 400)}`);
  }
}

// Salesforce: run a SOQL query and return all records.
export async function salesforce(query: string): Promise<Json[]> {
  const base = "/services/data/v66.0";
  let r = await proxy("salesforce", "GET", `${base}/query?q=${encodeURIComponent(query)}`);
  const records = [...r.records];
  while (!r.done && r.nextRecordsUrl) {
    r = await proxy("salesforce", "GET", r.nextRecordsUrl);
    records.push(...r.records);
  }
  return records;
}
export const soqlList = (xs: string[]) => xs.map((x) => `'${x.replace(/'/g, "")}'`).join(",");

export const gong = (path: string, body: unknown) => proxy("gong-oauth", "POST", path, body);

// Slack Web API. GET when there's no body, POST (JSON) otherwise.
export async function slack(method: string, params: Record<string, string>, body?: unknown): Promise<Json> {
  for (let attempt = 1; ; attempt++) {
    const r = body
      ? await proxy("slack", "POST", `/${method}`, body)
      : await proxy("slack", "GET", `/${method}?${new URLSearchParams(params)}`);
    if (r.ok) return r;
    if (r.error === "ratelimited" && attempt < 5) { await sleep(attempt * 5000); continue; }
    throw new Error(`Slack ${method}: ${r.error}`);
  }
}

export const notionApi = (method: string, path: string, body?: unknown) =>
  proxy("notion", method, path, body, { "Notion-Version": "2022-06-28" });

// Linear GraphQL. Throws if Linear isn't connected.
export async function linear(query: string, variables: Json): Promise<Json> {
  const r = await proxy("linear", "POST", "/graphql", { query, variables });
  if (r.errors) throw new Error(JSON.stringify(r.errors).slice(0, 300));
  return r.data;
}

// Claude through Replit AI Integrations. Returns the text reply.
export async function claude(model: string, system: string, user: string, maxTokens: number) {
  const started = Date.now();
  const res = await fetch(process.env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL + "/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": process.env.AI_INTEGRATIONS_ANTHROPIC_API_KEY!,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${model}: ${JSON.stringify(json).slice(0, 400)}`);
  const text = json.content.filter((c: Json) => c.type === "text").map((c: Json) => c.text).join("");
  return { text, usage: json.usage, ms: Date.now() - started };
}

// Pull the JSON object out of a model reply.
export const parseJson = (t: string) => JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
