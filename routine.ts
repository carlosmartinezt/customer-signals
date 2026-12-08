// Customer Signals routine: the deterministic steps, as one script.
// Runs with Node 22+ (`node routine.ts ...`, no build step). Needs no API keys:
// Salesforce, Gong and Slack go through the project's Replit connections, and the model
// call goes through Replit AI Integrations (AI_INTEGRATIONS_ANTHROPIC_*).
// Notion and Linear are done by the agent (the script cannot reach them).
//
// Run folder (e.g. /tmp/cs-run): config.json and prompt.md (written by the agent), one folder per call.
//
//   node routine.ts mapping <run>          Salesforce -> Slack channel changes (reads mapping-known.json)
//   node routine.ts calls <run>            find new pilot calls; per call: call.json, transcript.txt,
//                                          slack.txt, context-draft.md
//   node routine.ts analyze <run>/<call>   run the prompt; writes analysis.json and pages.json
//   node routine.ts recap <run>            build the Slack recap (needs <call>/notion.json); prints a preview
//   node routine.ts post <run>             post the recap to Slack; writes posted.json
//
// config.json: {
//   "pilots": [{ "name": "Teamworks", "salesforceId": "001...", "slackChannels": ["C..."] }],
//   "analyzed": ["<gong call id>", ...],   // from Analyzed Calls
//   "days": 14, "slackDays": 30, "model": "claude-opus-5-5",
//   "slackChannel": "C0CLE5PU85Q", "promptEdited": "2026-12-07"
// }
// <call>/notion.json (agent, after saving pages): { "analyzedCallPageId": "...",
//   "signalUrls": ["https://app.notion.com/p/...", ...] }   // same order as pages.json signals

import fs from "node:fs";
import path from "node:path";

type Json = any;
type Pilot = { name: string; salesforceId: string; slackChannels: string[] };
type Config = {
  pilots: Pilot[]; analyzed: string[]; days?: number; slackDays?: number;
  model?: string; slackChannel?: string; promptEdited?: string;
};

const SF = "/services/data/v66.0";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const readJson = (f: string): Json => JSON.parse(fs.readFileSync(f, "utf8"));
const writeJson = (f: string, v: unknown) => fs.writeFileSync(f, JSON.stringify(v, null, 1));
const decode = (s: string) =>
  (s ?? "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const day = (iso: string) => iso.slice(0, 10);
const fmtDay = (iso: string) =>
  new Date(iso.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const mmss = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

// ---------- Replit connections ----------

async function proxy(connector: string, method: string, p: string, body?: unknown): Promise<Json> {
  const url = "https://" + process.env.REPLIT_CONNECTORS_HOSTNAME + "/api/v2/proxy" + p;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        "X-Replit-Token": "repl " + process.env.REPL_IDENTITY,
        "Connector-Name": connector,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (res.ok) return text ? JSON.parse(text) : {};
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await sleep((Number(res.headers.get("retry-after")) || attempt * attempt) * 1000);
      continue;
    }
    throw new Error(`${connector} ${method} ${p.slice(0, 80)}: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
}

async function soql(q: string): Promise<Json[]> {
  let r = await proxy("salesforce", "GET", `${SF}/query?q=${encodeURIComponent(q)}`);
  const out = [...r.records];
  while (!r.done && r.nextRecordsUrl) {
    r = await proxy("salesforce", "GET", r.nextRecordsUrl);
    out.push(...r.records);
  }
  return out;
}

async function slack(method: string, params: Record<string, string>, body?: unknown): Promise<Json> {
  for (let attempt = 1; ; attempt++) {
    const r = body
      ? await proxy("slack", "POST", `/${method}`, body)
      : await proxy("slack", "GET", `/${method}?${new URLSearchParams(params)}`);
    if (r.ok) return r;
    if (r.error === "ratelimited" && attempt < 5) { await sleep(attempt * 5000); continue; }
    throw new Error(`Slack ${method}: ${r.error}`);
  }
}

const ids = (xs: string[]) => xs.map((x) => `'${x.replace(/'/g, "")}'`).join(",");

// ---------- 1. mapping ----------
// Prints the changes to apply to Customer Slack Mapping. Only adds channels, never removes them.
// mapping-known.json (agent, from Notion): [{ "salesforceId", "type", "channelIds": [] }]

async function mapping(run: string) {
  const known: Json[] = readJson(path.join(run, "mapping-known.json"));
  const byId = new Map(known.map((k) => [k.salesforceId.slice(0, 15), k]));
  const accounts = await soql(`SELECT Id, Name, Type FROM Account WHERE Type = 'Customer'`);
  const onboarding = await soql(
    `SELECT Account__c, Account__r.Name, Account__r.Type, Customer_Slack_Channel_Name__c FROM Onboarding__c
     WHERE Customer_Slack_Channel_Name__c != null`);
  const acct = new Map<string, { id: string; name: string; type: string; raw: Set<string> }>();
  for (const a of accounts) acct.set(a.Id.slice(0, 15), { id: a.Id, name: a.Name, type: a.Type, raw: new Set() });
  for (const o of onboarding) {
    const k = o.Account__c.slice(0, 15);
    if (!acct.has(k)) acct.set(k, { id: o.Account__c, name: o.Account__r?.Name, type: o.Account__r?.Type, raw: new Set() });
    for (const v of String(o.Customer_Slack_Channel_Name__c).split(/[\s,;]+/)) {
      const m = v.match(/channel=([^&\s]+)/) || v.match(/archives\/([A-Z0-9]+)/);
      const c = (m ? m[1] : v).replace(/^#/, "").trim();
      if (c) acct.get(k)!.raw.add(c);
    }
  }
  // Resolve channel IDs and names, only for channels not already in Notion.
  const knownIds = new Set(known.flatMap((k) => k.channelIds ?? []));
  const names = new Map<string, string>(); // id -> name
  const wantNames = new Set<string>();
  for (const a of acct.values()) for (const c of a.raw) {
    if (/^[CG][A-Z0-9]{8,}$/.test(c)) { if (!knownIds.has(c)) names.set(c, ""); } else wantNames.add(c.toLowerCase());
  }
  for (const id of names.keys()) {
    try { names.set(id, (await slack("conversations.info", { channel: id })).channel.name); }
    catch { names.set(id, "?"); }
    await sleep(1300);
  }
  const nameToId = new Map<string, string>();
  if (wantNames.size) {
    let cursor = "";
    for (let page = 0; page < 200 && nameToId.size < wantNames.size; page++) {
      const r = await slack("conversations.list", { limit: "1000", types: "public_channel,private_channel", ...(cursor ? { cursor } : {}) });
      for (const c of r.channels) if (wantNames.has(c.name)) { nameToId.set(c.name, c.id); names.set(c.id, c.name); }
      cursor = r.response_metadata?.next_cursor;
      if (!cursor) break;
      await sleep(3000);
    }
  }
  const add: Json[] = [], update: Json[] = [], unresolved: Json[] = [];
  for (const [k, a] of acct) {
    const chIds = [...a.raw].map((c) => (/^[CG][A-Z0-9]{8,}$/.test(c) ? c : nameToId.get(c.toLowerCase()) ?? ""))
      .filter((c) => c && names.get(c) !== "?");
    for (const c of a.raw) if (!/^[CG][A-Z0-9]{8,}$/.test(c) && !nameToId.has(c.toLowerCase())) unresolved.push({ account: a.name, channel: c });
    const row = byId.get(k);
    if (!row) {
      if (a.type === "Customer" || chIds.length)
        add.push({ salesforceId: a.id, name: a.name, type: a.type, channelIds: chIds, channelNames: chIds.map((c) => "#" + (names.get(c) || c)) });
      continue;
    }
    const newCh = chIds.filter((c) => !(row.channelIds ?? []).includes(c));
    if (newCh.length || row.type !== a.type)
      update.push({ salesforceId: row.salesforceId, name: a.name, type: a.type, addChannelIds: newCh, addChannelNames: newCh.map((c) => "#" + (names.get(c) || c)) });
  }
  // Rows in Notion that are no longer Customers and have no Onboarding channel: report their current type.
  const gone = known.filter((k) => !acct.has(k.salesforceId.slice(0, 15)) && k.type === "Customer");
  if (gone.length) {
    const now = await soql(`SELECT Id, Type FROM Account WHERE Id IN (${ids(gone.map((g) => g.salesforceId))})`);
    for (const a of now) update.push({ salesforceId: a.Id, type: a.Type, addChannelIds: [], addChannelNames: [] });
  }
  writeJson(path.join(run, "mapping-changes.json"), { add, update, unresolved });
  console.log(`${acct.size} accounts checked: ${add.length} to add, ${update.length} to update, ${unresolved.length} channel names not found`);
}

// ---------- 2. calls ----------

async function calls(run: string) {
  const cfg: Config = readJson(path.join(run, "config.json"));
  const days = cfg.days ?? 14;
  const recs = await soql(
    `SELECT Gong__Call_ID__c, Gong__Title__c, Gong__Call_Start__c, Gong__Scope__c, Gong__Is_Private__c,
     Gong__Call_Duration_sec__c, Gong__Primary_Account__c, Gong__Call_Brief__c
     FROM Gong__Gong_Call__c WHERE Gong__Primary_Account__c IN (${ids(cfg.pilots.map((p) => p.salesforceId))})
     AND Gong__Call_Start__c = LAST_N_DAYS:120 ORDER BY Gong__Call_Start__c DESC`);
  const since = Date.now() - days * 86400e3;
  const done = new Set(cfg.analyzed);
  const isNew = (r: Json) => Date.parse(r.Gong__Call_Start__c) >= since && r.Gong__Scope__c === "External" &&
    !r.Gong__Is_Private__c && (r.Gong__Call_Duration_sec__c ?? 0) >= 300 && !done.has(r.Gong__Call_ID__c);
  const fresh = recs.filter(isNew);
  console.log(`${fresh.length} new call(s) in the last ${days} days`);
  if (!fresh.length) return;

  const profiles = new Map<string, Json>();
  for (const a of await soql(
    `SELECT Id, Name, Industry, NumberOfEmployees, Website, Associated_ACV__c, Renewal_Date__c, Active_Products__c,
     Support_SLA_Level__c, Account_Manager__r.Name, Replit_org_id__c,
     (SELECT Name, StageName, Amount, CloseDate FROM Opportunities WHERE IsClosed = false)
     FROM Account WHERE Id IN (${ids(cfg.pilots.map((p) => p.salesforceId))})`)) profiles.set(a.Id.slice(0, 15), a);

  const slackCache = new Map<string, string>();
  for (const r of fresh) {
    const id = r.Gong__Call_ID__c;
    const pilot = cfg.pilots.find((p) => p.salesforceId.slice(0, 15) === r.Gong__Primary_Account__c.slice(0, 15))!;
    const dir = path.join(run, id);
    fs.mkdirSync(dir, { recursive: true });

    const g = (await proxy("gong-oauth", "POST", "/v2/calls/extensive", {
      filter: { callIds: [id] }, contentSelector: { exposedFields: { parties: true } },
    })).calls[0];
    if (g.metaData.isPrivate || g.metaData.scope === "Internal") { console.log(`skip ${id}: private or internal in Gong`); continue; }
    const speakers = new Map<string, Json>(g.parties.filter((p: Json) => p.speakerId).map((p: Json) => [p.speakerId, p]));
    const t = (await proxy("gong-oauth", "POST", "/v2/calls/transcript", { filter: { callIds: [id] } })).callTranscripts[0];
    const lines: string[] = [];
    let last = "";
    for (const mono of t.transcript) {
      const who = speakers.get(mono.speakerId)?.name || "Unknown speaker";
      const text = mono.sentences.map((s: Json) => s.text).join(" ");
      if (who === last) lines[lines.length - 1] += " " + text;
      else lines.push(`[${mmss(mono.sentences[0].start)}] ${who}: ${text}`);
      last = who;
    }
    fs.writeFileSync(path.join(dir, "transcript.txt"), lines.join("\n") + "\n");

    const prof = profiles.get(pilot.salesforceId.slice(0, 15));
    const call = {
      id, customer: pilot.name, salesforceId: pilot.salesforceId, title: decode(g.metaData.title),
      started: g.metaData.started, durationMin: Math.round(g.metaData.duration / 60), url: g.metaData.url,
      acv: prof?.Associated_ACV__c ?? null, renewal: prof?.Renewal_Date__c ?? null,
      parties: g.parties.map((p: Json) => ({ name: p.name, title: p.title, email: p.emailAddress, affiliation: p.affiliation })),
    };
    writeJson(path.join(dir, "call.json"), call);

    if (!slackCache.has(pilot.salesforceId)) slackCache.set(pilot.salesforceId, await slackHistory(pilot.slackChannels, cfg.slackDays ?? 30));
    fs.writeFileSync(path.join(dir, "slack.txt"), slackCache.get(pilot.salesforceId)!);

    const past = recs.filter((p) => p.Gong__Primary_Account__c.slice(0, 15) === r.Gong__Primary_Account__c.slice(0, 15) &&
      p.Gong__Call_ID__c !== id && p.Gong__Scope__c === "External" && !p.Gong__Is_Private__c && (p.Gong__Call_Duration_sec__c ?? 0) >= 300);
    fs.writeFileSync(path.join(dir, "context-draft.md"), contextDraft(call, prof, past));
    console.log(`${id}  ${day(call.started)}  ${pilot.name}  ${call.title}  (${lines.length} transcript lines)`);
  }
}

async function slackHistory(channels: string[], days: number): Promise<string> {
  const oldest = String(Math.floor(Date.now() / 1000 - days * 86400));
  const users = new Map<string, string>();
  const who = async (m: Json) => {
    if (!m.user) return m.username || m.bot_profile?.name || "bot";
    if (!users.has(m.user)) {
      try { const u = (await slack("users.info", { user: m.user })).user; users.set(m.user, u.real_name || u.name); }
      catch { users.set(m.user, m.user); }
    }
    return users.get(m.user)!;
  };
  const clean = async (s: string) => {
    let out = s ?? "";
    for (const u of new Set([...out.matchAll(/<@([A-Z0-9]+)>/g)].map((x) => x[1]))) out = out.replaceAll(`<@${u}>`, "@" + (await who({ user: u })));
    return out.replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1").replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)").replace(/\n+/g, " ");
  };
  const ts = (t: string) => new Date(Number(t) * 1000).toISOString().slice(0, 16).replace("T", " ");
  const out: string[] = [];
  for (const ch of channels) {
    const info = (await slack("conversations.info", { channel: ch })).channel;
    out.push(`## #${info.name} (${ch}${info.is_ext_shared ? ", shared with customer" : ""})`);
    const msgs: Json[] = [];
    let cursor = "";
    do {
      const r = await slack("conversations.history", { channel: ch, oldest, limit: "200", ...(cursor ? { cursor } : {}) });
      msgs.push(...r.messages);
      cursor = r.response_metadata?.next_cursor;
      await sleep(1200);
    } while (cursor);
    for (const m of msgs.reverse()) {
      if (m.subtype === "channel_join") continue;
      out.push(`[${ts(m.ts)}] ${await who(m)}: ${await clean(m.text)}`);
      if (m.reply_count) {
        const rep = await slack("conversations.replies", { channel: ch, ts: m.ts, limit: "200" });
        for (const x of rep.messages.slice(1)) out.push(`    > [${ts(x.ts)}] ${await who(x)}: ${await clean(x.text)}`);
        await sleep(1200);
      }
    }
    out.push("");
  }
  return out.join("\n");
}

function contextDraft(call: Json, prof: Json, past: Json[]): string {
  const side = (a: string) => call.parties.filter((p: Json) => p.affiliation === a && p.name)
    .map((p: Json) => p.name + (p.title ? ` (${p.title})` : "")).join(", ") || "none listed";
  const money = (n: number) => (n ? `$${Math.round(n / 1000)}K` : "unknown");
  const opps = (prof?.Opportunities?.records ?? []).map((o: Json) => `${o.Name} (${o.StageName}, ${money(o.Amount)}, close ${o.CloseDate})`);
  return `# Context pack: ${call.title} (${fmtDay(call.started)})

Built ${fmtDay(new Date().toISOString())}. Each section lists its source.

## 1. The call (Gong)

- Gong: ${call.url} (${call.durationMin} min)
- Customer: ${side("External")}
- Replit: ${side("Internal")}
- Other or unknown: ${side("Unknown")}
- Full transcript: transcript.txt (timestamps mm:ss from call start)

## 2. Customer profile (Salesforce, ${fmtDay(new Date().toISOString())})

- ${String(prof?.Name).replace(/\.$/, "")}. ${prof?.Industry ?? ""}. ${prof?.NumberOfEmployees ?? "?"} employees. ${prof?.Website ?? ""}
- ACV ${money(prof?.Associated_ACV__c)}. Renewal ${prof?.Renewal_Date__c ?? "unknown"}. Products: ${prof?.Active_Products__c ?? "unknown"}. Support: ${prof?.Support_SLA_Level__c ?? "unknown"}.
- Account manager: ${prof?.Account_Manager__r?.Name ?? "unknown"}. Replit org id: ${prof?.Replit_org_id__c ?? "unknown"}.
- Open opportunities: ${opps.join("; ") || "none"}

## 3. Other calls with this customer (Gong briefs, last 120 days)

${past.map((p) => `- ${fmtDay(p.Gong__Call_Start__c)}, ${decode(p.Gong__Title__c)}: ${decode(p.Gong__Call_Brief__c ?? "").replace(/\s+/g, " ").slice(0, 600) || "(no brief)"}`).join("\n") || "- none"}

## 4. Signals already logged for this customer (Notion)

AGENT: list existing Customer Signals rows for this customer (priority and title).

## 5. Slack

AGENT: summarize slack.txt (decisions, open issues, what Replit promised or shipped). Background only.

## 6. Replit platform context (Linear, docs)

AGENT: for each topic in the call, what exists, what is planned (Linear), or "nothing found".

## 7. Not included (gaps)

AGENT: what is missing.
`;
}

// ---------- 3. analyze ----------

const HARNESS = `
You will get a context pack (customer and Replit platform background) and one conversation transcript.
Analyze only the conversation. Use the context pack to judge whether a need is already met, already known, or new.
Quotes must be copied word for word from the transcript, from customer speakers only (not Replit staff).

Reply with only a JSON object:
{"call_summary":"one line, at most 15 words, on what this call was about for the customer",
 "signals":[{"title":"","priority":"P0|P1|P2","customer_goal_and_experience":"","sentiment":"","workflow_stage":"","signal_type":"","platform_opportunity":"","evidence":[{"quote":"","speaker":"","timestamp":"mm:ss"}],"ambiguity":"Low|Mid","ambiguity_question":"","follow_up_question":"","context_check":"what the context pack says about this (known issue, shipped, nothing found)"}],
 "excluded":[{"topic":"","reason":""}]}
Order signals from most to least important. "excluded" lists topics you considered and left out, with the reason.`;

async function analyze(dir: string) {
  const run = path.dirname(dir);
  const cfg: Config = readJson(path.join(run, "config.json"));
  const model = cfg.model ?? "claude-opus-5-5";
  const prompt = fs.readFileSync(path.join(run, "prompt.md"), "utf8");
  const context = fs.readFileSync(path.join(dir, "context-pack.md"), "utf8");
  if (context.includes("AGENT:")) throw new Error("context-pack.md still has AGENT: placeholders");
  const transcript = fs.readFileSync(path.join(dir, "transcript.txt"), "utf8");
  const call = readJson(path.join(dir, "call.json"));

  const started = Date.now();
  const res = await fetch(process.env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL + "/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": process.env.AI_INTEGRATIONS_ANTHROPIC_API_KEY!,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model, max_tokens: 16000,
      system: prompt + "\n\n## Harness\n" + HARNESS,
      messages: [{ role: "user", content: `<context_pack>\n${context}\n</context_pack>\n\n<transcript>\n${transcript}\n</transcript>` }],
    }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(json));
  const text = json.content.filter((c: Json) => c.type === "text").map((c: Json) => c.text).join("");
  const out = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));

  // Every quote must appear word for word in the transcript (ignoring case and punctuation).
  const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
  const tnorm = norm(transcript.replace(/^\[\d+:\d+(?::\d+)?\] [^:]+: /gm, ""));
  for (const s of out.signals ?? []) {
    for (const e of s.evidence ?? []) e.quote_found = tnorm.includes(norm(e.quote));
    if (!["P0", "P1", "P2"].includes(s.priority)) s.priority = "P2"; // the prompt says: when unsure, pick the lower one
  }
  const meta = { model, ms: Date.now() - started, usage: json.usage, analyzed_at: new Date().toISOString() };
  writeJson(path.join(dir, "analysis.json"), { meta, ...out });

  const verified = (out.signals ?? []).filter((s: Json) => s.evidence?.length && s.evidence.every((e: Json) => e.quote_found));
  writeJson(path.join(dir, "pages.json"), notionPages(call, out, verified, context, model, cfg.promptEdited));
  console.log(`${out.signals?.length ?? 0} signals, ${verified.length} verified, ${Math.round(meta.ms / 1000)}s`);
  console.log(`Summary: ${out.call_summary}`);
  for (const s of out.signals ?? []) console.log(`- ${s.priority} ${s.ambiguity} ${s.title}${verified.includes(s) ? "" : "  (NOT VERIFIED)"}`);
}

// Notion-flavored markdown: escape the characters Notion treats as markup.
const md = (s: string) => String(s ?? "").replace(/\\/g, "\\\\").replace(/</g, "\\<").replace(/\$/g, "\\$").replace(/\*/g, "\\*");

function notionPages(call: Json, out: Json, verified: Json[], context: string, model: string, promptEdited?: string) {
  const date = day(call.started);
  const when = fmtDay(call.started);
  const common = {
    Customer: call.customer, "Gong call ID": call.id, Model: model,
    "date:Call date:start": date, "date:Call date:is_datetime": 0,
  };
  const signals = verified.map((s: Json) => ({
    properties: {
      ...common, Signal: s.title, Priority: s.priority, Ambiguity: s.ambiguity, Status: "New",
      Call: call.url, "Call title": call.title, Stage: s.workflow_stage, Type: s.signal_type,
      ...(call.acv ? { ACV: call.acv } : {}),
      ...(call.renewal ? { "date:Renewal:start": call.renewal, "date:Renewal:is_datetime": 0 } : {}),
    },
    content: [
      "### Customer goal and experience", "", md(s.customer_goal_and_experience), "",
      "### Sentiment", "", md(s.sentiment), "",
      "### Platform opportunity (inference)", "", md(s.platform_opportunity), "",
      "### Evidence", "",
      ...s.evidence.flatMap((e: Json) => [`> "${md(e.quote)}"<br />${md(e.speaker)}, ${when} at ${e.timestamp} · [Recording](${call.url})`, ""]),
      "### Suggested follow-up question", "", md(s.follow_up_question), "",
      "### What we already know", "", md(s.context_check), "",
      "---", "",
      `<i>Source: </i>[<i>${md(call.title)}</i>](${call.url})<i>, ${when}. Found by Customer Signals (${model}). Add yourself to +1 if this matters to you. Comment to correct it or add context.</i>`,
    ].join("\n"),
  }));
  const analyzedCall = {
    properties: {
      ...common, Call: call.title, Recording: call.url, Summary: out.call_summary,
      "Signals found": out.signals?.length ?? 0, "Signals posted": verified.length,
      "date:Analyzed at:start": day(new Date().toISOString()), "date:Analyzed at:is_datetime": 0,
      ...(promptEdited ? { "date:Prompt edited:start": promptEdited, "date:Prompt edited:is_datetime": 0 } : {}),
    },
    content: "## Context pack used\n\n" + md(context).replace(/^# /m, "### ").replace(/^## /gm, "#### "),
  };
  return { signals, analyzedCall };
}

// ---------- 4. recap ----------

const PRI = ["P0", "P1", "P2"], AMB = ["Low", "Mid", "High"];

function recap(run: string) {
  const byCustomer = new Map<string, Json[]>();
  for (const d of fs.readdirSync(run)) {
    const dir = path.join(run, d);
    if (!fs.existsSync(path.join(dir, "notion.json"))) continue;
    const call = readJson(path.join(dir, "call.json"));
    const a = readJson(path.join(dir, "analysis.json"));
    const pages = readJson(path.join(dir, "pages.json"));
    const n = readJson(path.join(dir, "notion.json"));
    const signals = pages.signals.map((p: Json, i: number) => ({
      title: p.properties.Signal, priority: p.properties.Priority, ambiguity: p.properties.Ambiguity, url: n.signalUrls[i],
    }));
    if (!signals.length) continue; // quiet: nothing to post for this call
    (byCustomer.get(call.customer) ?? byCustomer.set(call.customer, []).get(call.customer)!)
      .push({ call, summary: a.call_summary, signals, analyzedCallPageId: n.analyzedCallPageId });
  }
  const messages = [...byCustomer].map(([customer, items]) => {
    const c0 = items[0].call;
    const all = items.flatMap((i) => i.signals)
      .sort((a: Json, b: Json) => PRI.indexOf(a.priority) - PRI.indexOf(b.priority) || AMB.indexOf(a.ambiguity) - AMB.indexOf(b.ambiguity));
    const links = items.map((i) => `<${i.call.url}|${i.call.title}> (${new Date(i.call.started).toLocaleDateString("en-US", { month: "short", day: "numeric" })})`).join(", ");
    const renews = c0.renewal ? `, renews ${new Date(c0.renewal + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", year: "numeric" })}` : "";
    const acv = c0.acv ? `$${Math.round(c0.acv / 1000)}K ACV` : "ACV unknown";
    const count = (p: string) => all.filter((s: Json) => s.priority === p).length;
    const pri = ["P0", "P1"].filter((p) => count(p)).map((p) => `${count(p)} ${p}${count(p) > 1 ? "s" : ""}`);
    const low = all.filter((s: Json) => s.ambiguity === "Low").length;
    const text = [
      `🛜 New Customer signals: ${links}`, "",
      `*Client*: ${customer} (${acv}${renews})`,
      `*Summary*: ${items.map((i) => i.summary).join(" ")}`, "",
      [`${all.length} customer signals`, ...pri, `${low} with low ambiguity`].join(", "),
    ].join("\n");
    const thread = all.map((s: Json, i: number) => `${i + 1}. <${s.url}|${s.title}> (${s.priority}, Ambiguity: ${s.ambiguity.toLowerCase()})`).join("\n");
    return { customer, text, thread, analyzedCallPageIds: items.map((i) => i.analyzedCallPageId) };
  });
  writeJson(path.join(run, "recap.json"), messages);
  if (!messages.length) console.log("Nothing to post (quiet day).");
  for (const m of messages) console.log(`${m.text}\n\nThread:\n${m.thread}\n\n----`);
}

// ---------- 5. post ----------

async function post(run: string) {
  const cfg: Config = readJson(path.join(run, "config.json"));
  const channel = cfg.slackChannel ?? "C0CLE5PU85Q";
  const posted: Json[] = [];
  for (const m of readJson(path.join(run, "recap.json"))) {
    const top = await slack("chat.postMessage", {}, { channel, text: m.text, unfurl_links: false, unfurl_media: false });
    await slack("chat.postMessage", {}, { channel, thread_ts: top.ts, text: m.thread, unfurl_links: false, unfurl_media: false });
    const link = (await slack("chat.getPermalink", { channel, message_ts: top.ts })).permalink;
    posted.push({ customer: m.customer, link, analyzedCallPageIds: m.analyzedCallPageIds });
    console.log(`${m.customer}: ${link}`);
  }
  writeJson(path.join(run, "posted.json"), posted);
}

// ---------- main ----------

const [cmd, arg] = process.argv.slice(2);
const commands: Record<string, (a: string) => unknown> = { mapping, calls, analyze, recap, post };
if (!commands[cmd] || !arg) {
  console.error("Usage: node routine.ts <mapping|calls|analyze|recap|post> <run folder or call folder>");
  process.exit(2);
}
try {
  await commands[cmd](arg);
} catch (e) {
  console.error(String((e as Error).stack ?? e));
  process.exit(1);
}
