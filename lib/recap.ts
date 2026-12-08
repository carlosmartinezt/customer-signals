// The Slack recap: one message per customer, with the signals as a numbered thread reply.

import { slack } from "./connections.ts";
import { updatePage } from "./notion.ts";
import type { Saved } from "./save.ts";
import { config } from "./util.ts";

export type RecapMessage = { customer: string; text: string; thread: string; analyzedCallPageIds: string[] };

const PRIORITY = ["P0", "P1", "P2"], AMBIGUITY = ["Low", "Mid", "High"];
const shortDate = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(iso.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });

export function buildRecap(results: Saved[]): RecapMessage[] {
  const byCustomer = Map.groupBy(results.filter((r) => r.signals.length), (r) => r.call.customer);
  return [...byCustomer].map(([customer, calls]) => {
    const signals = calls.flatMap((c) => c.signals)
      .sort((a, b) => PRIORITY.indexOf(a.priority) - PRIORITY.indexOf(b.priority) || AMBIGUITY.indexOf(a.ambiguity) - AMBIGUITY.indexOf(b.ambiguity));
    const { acv, renewal } = calls[0];
    const count = (p: string) => signals.filter((s) => s.priority === p).length;

    const callLinks = calls.map((c) => `<${c.call.url}|${c.call.title}> (${shortDate(c.call.started, { month: "short", day: "numeric" })})`).join(", ");
    const client = `${acv ? `$${Math.round(acv / 1000)}K ACV` : "ACV unknown"}${renewal ? `, renews ${shortDate(renewal, { month: "short", year: "numeric" })}` : ""}`;
    const counts = [
      `${signals.length} customer signals`,
      ...["P0", "P1"].filter(count).map((p) => `${count(p)} ${p}${count(p) > 1 ? "s" : ""}`),
      `${signals.filter((s) => s.ambiguity === "Low").length} with low ambiguity`,
    ].join(", ");

    const text = [
      `🛜 New Customer signals: ${callLinks}`,
      "",
      `*Client*: ${customer} (${client})`,
      `*Summary*: ${calls.map((c) => c.summary).join(" ")}`,
      "",
      counts,
    ].join("\n");
    const thread = signals.map((s, i) => `${i + 1}. <${s.url}|${s.title}> (${s.priority}, Ambiguity: ${s.ambiguity.toLowerCase()})`).join("\n");
    return { customer, text, thread, analyzedCallPageIds: calls.map((c) => c.analyzedCallPageId) };
  });
}

// Posts each message and its thread, then saves the message link in Analyzed Calls.
export async function postRecap(messages: RecapMessage[], onPosted: (customer: string, link: string) => void) {
  const channel = config.slackChannel;
  for (const m of messages) {
    const top = await slack("chat.postMessage", {}, { channel, text: m.text, unfurl_links: false, unfurl_media: false });
    await slack("chat.postMessage", {}, { channel, thread_ts: top.ts, text: m.thread, unfurl_links: false, unfurl_media: false });
    const link = (await slack("chat.getPermalink", { channel, message_ts: top.ts })).permalink;
    onPosted(m.customer, link);
    for (const id of m.analyzedCallPageIds) await updatePage(id, { "Slack recap": { url: link } });
  }
}
