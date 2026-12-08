// Step 6: Build the Slack recap preview, and post it after user approval.
//
// Groups saved calls by customer (one top-level Slack message per customer)
// with all verified signals listed in a numbered thread reply.
// When posted, saves the Slack permalink back to each Customer Calls row in Notion.

import { slack } from "../lib/connections.ts";
import { updatePage } from "../lib/notion.ts";
import { config } from "../lib/util.ts";
import type { Saved } from "./step_5_save_to_notion.ts";

export type RecapMessage = {
  customer: string;
  text: string;
  thread: string;
  analyzedCallPageIds: string[];
};

const PRIORITY_ORDER = ["P0", "P1", "P2"];
const AMBIGUITY_ORDER = ["Low", "Mid", "High"];

const shortDate = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Date(iso.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });

export function buildSlackRecap(results: Saved[]): RecapMessage[] {
  const callsWithSignals = results.filter((r) => r.signals.length > 0);
  const byCustomer = Map.groupBy(callsWithSignals, (r) => r.call.customer);

  return [...byCustomer].map(([customer, calls]) => {
    const signals = calls
      .flatMap((c) => c.signals)
      .sort(
        (a, b) =>
          PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority) ||
          AMBIGUITY_ORDER.indexOf(a.ambiguity) - AMBIGUITY_ORDER.indexOf(b.ambiguity),
      );

    const { acv, renewal } = calls[0];
    const countPriority = (p: string) => signals.filter((s) => s.priority === p).length;

    const callLinks = calls
      .map((c) => `<${c.call.url}|${c.call.title}> (${shortDate(c.call.started, { month: "short", day: "numeric" })})`)
      .join(", ");

    const clientDetails = [
      acv ? `$${Math.round(acv / 1000)}K ACV` : "ACV unknown",
      ...(renewal ? [`renews ${shortDate(renewal, { month: "short", year: "numeric" })}`] : []),
    ].join(", ");

    const counts = [
      `${signals.length} customer signals`,
      ...["P0", "P1"]
        .filter(countPriority)
        .map((p) => `${countPriority(p)} ${p}${countPriority(p) > 1 ? "s" : ""}`),
      `${signals.filter((s) => s.ambiguity === "Low").length} with low ambiguity`,
    ].join(", ");

    const text = [
      `🛜 New Customer signals: ${callLinks}`,
      "",
      `*Client*: ${customer} (${clientDetails})`,
      `*Summary*: ${calls.map((c) => c.summary).join(" ")}`,
      "",
      counts,
    ].join("\n");

    const thread = signals
      .map((s, i) => `${i + 1}. <${s.url}|${s.title}> (${s.priority}, Ambiguity: ${s.ambiguity.toLowerCase()})`)
      .join("\n");

    return {
      customer,
      text,
      thread,
      analyzedCallPageIds: calls.map((c) => c.analyzedCallPageId),
    };
  });
}

// Posts each customer's message and thread reply to Slack, then saves the link on each Customer Calls row in Notion.
export async function postSlackRecap(
  messages: RecapMessage[],
  onPosted: (customer: string, link: string) => void,
) {
  const channel = config.slackChannel;
  for (const message of messages) {
    const top = await slack("chat.postMessage", {}, {
      channel,
      text: message.text,
      unfurl_links: false,
      unfurl_media: false,
    });
    await slack("chat.postMessage", {}, {
      channel,
      thread_ts: top.ts,
      text: message.thread,
      unfurl_links: false,
      unfurl_media: false,
    });
    const link = (await slack("chat.getPermalink", { channel, message_ts: top.ts })).permalink;
    onPosted(message.customer, link);

    for (const pageId of message.analyzedCallPageIds) {
      await updatePage(pageId, { "Slack recap": { url: link } });
    }
  }
}
