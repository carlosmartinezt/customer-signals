// Keeps the Customers database in sync with Salesforce: adds new customers and new channels,
// and updates account types, ACV, ARR and renewal dates. Never removes channels, since some are added by hand.
// Channels come from the "Customer Slack Channel Name" field on Salesforce Onboarding records.

import { salesforce, slack, soqlList } from "./connections.ts";
import * as N from "./notion.ts";
import { config, log, sleep, type Json } from "./util.ts";

const key = (id: string) => String(id ?? "").slice(0, 15);
const isChannelId = (c: string) => /^[CG][A-Z0-9]{8,}$/.test(c);

type Account = {
  id: string; name: string; type: string;
  acv: number | null; arr: number | null; renewal: string | null;
  channels: Set<string>;
};

export async function refreshSlackMapping(dryRun: boolean): Promise<string[]> {
  log("Refreshing Customers...");
  const rows = await N.queryDatabase(config.notion.mapping);
  const rowById = new Map(rows.map((r) => [key(N.prop(r, "Salesforce ID")), r]));
  const channelIds = (r: Json) => String(N.prop(r, "Slack channel IDs") ?? "").split(/[,\s]+/).filter(Boolean);

  const accounts = await salesforceAccountsWithChannels();
  const names = await resolveChannels(accounts, new Set(rows.flatMap(channelIds)));
  const label = (c: string) => "#" + (names.byId.get(c) || c);

  const unclear: string[] = [];
  let added = 0, updated = 0;
  for (const [k, a] of accounts) {
    const ids = [...a.channels].map((c) => (isChannelId(c) ? c : names.idByName.get(c.toLowerCase()) ?? "")).filter((c) => c && names.byId.get(c) !== "?");
    for (const c of a.channels) if (!isChannelId(c) && !names.idByName.has(c.toLowerCase())) unclear.push(`${a.name}: "${c}"`);
    const row = rowById.get(k);

    if (!row) {
      if (a.type !== "Customer" && !ids.length) continue;
      log(`  add ${a.name} (${a.type})${ids.length ? " " + ids.map(label).join(", ") : ""}`);
      added++;
      if (!dryRun) {
        const props: Json = {
          Customer: N.title(a.name), "Salesforce ID": N.text(a.id), "Account type": N.select(a.type || "Customer"),
          "Slack channel IDs": N.text(ids.join(", ")), "Slack channels": N.text(ids.map(label).join(", ")),
        };
        if (a.acv != null) props.ACV = N.number(a.acv);
        if (a.arr != null) props.ARR = N.number(a.arr);
        if (a.renewal) props["Renewal date"] = N.date(a.renewal);
        await N.createPage(config.notion.mapping, props);
      }
      continue;
    }

    const have = channelIds(row);
    const newIds = ids.filter((c) => !have.includes(c));
    const props: Json = {};
    if (a.type && N.prop(row, "Account type") !== a.type) props["Account type"] = N.select(a.type);
    if (a.acv != null && N.prop(row, "ACV") !== a.acv) props.ACV = N.number(a.acv);
    if (a.arr != null && N.prop(row, "ARR") !== a.arr) props.ARR = N.number(a.arr);
    if (a.renewal && N.prop(row, "Renewal date") !== a.renewal) props["Renewal date"] = N.date(a.renewal);
    if (newIds.length) {
      props["Slack channel IDs"] = N.text([...have, ...newIds].join(", "));
      props["Slack channels"] = N.text([N.prop(row, "Slack channels"), ...newIds.map(label)].filter(Boolean).join(", "));
    }
    if (!Object.keys(props).length) continue;
    log(`  update ${a.name}: ${Object.keys(props).join(", ")}`);
    updated++;
    if (!dryRun) await N.updatePage(row.id, props);
  }

  // Rows marked Customer that Salesforce no longer lists as Customer: update their type.
  const gone = rows.filter((r) => !accounts.has(key(N.prop(r, "Salesforce ID"))) && N.prop(r, "Account type") === "Customer");
  if (gone.length) {
    const now = await salesforce(`SELECT Id, Name, Type FROM Account WHERE Id IN (${soqlList(gone.map((g) => N.prop(g, "Salesforce ID")))})`);
    for (const a of now) {
      if (!a.Type || a.Type === "Customer") continue;
      log(`  update ${a.Name}: ${a.Type}`);
      updated++;
      if (!dryRun) await N.updatePage(rowById.get(key(a.Id)).id, { "Account type": N.select(a.Type) });
    }
  }

  log(`Customers: ${accounts.size} accounts checked, ${added} added, ${updated} updated${dryRun ? " (dry run, nothing saved)" : ""}.`);
  if (unclear.length) log(`Unclear Slack channels (name not found in Slack):\n${unclear.map((u) => "  - " + u).join("\n")}`);
  return unclear;
}

// Customer accounts, plus any account with an Onboarding Slack channel. Channels are raw: IDs or names.
async function salesforceAccountsWithChannels() {
  const accounts = new Map<string, Account>();
  for (const a of await salesforce(`SELECT Id, Name, Type, Associated_ACV__c, Associated_ARR__c, Renewal_Date__c FROM Account WHERE Type = 'Customer'`))
    accounts.set(key(a.Id), {
      id: a.Id, name: a.Name, type: a.Type,
      acv: a.Associated_ACV__c ?? null, arr: a.Associated_ARR__c ?? null, renewal: a.Renewal_Date__c ?? null,
      channels: new Set(),
    });
  const onboarding = await salesforce(
    `SELECT Account__c, Account__r.Name, Account__r.Type, Account__r.Associated_ACV__c, Account__r.Associated_ARR__c, Account__r.Renewal_Date__c, Customer_Slack_Channel_Name__c
     FROM Onboarding__c WHERE Customer_Slack_Channel_Name__c != null`);
  for (const o of onboarding) {
    const k = key(o.Account__c);
    if (!accounts.has(k)) accounts.set(k, {
      id: o.Account__c, name: o.Account__r?.Name, type: o.Account__r?.Type,
      acv: o.Account__r?.Associated_ACV__c ?? null, arr: o.Account__r?.Associated_ARR__c ?? null, renewal: o.Account__r?.Renewal_Date__c ?? null,
      channels: new Set(),
    });
    for (const v of String(o.Customer_Slack_Channel_Name__c).split(/[\s,;]+/)) {
      const m = v.match(/channel=([^&\s]+)/) || v.match(/archives\/([A-Z0-9]+)/); // links to channels
      const c = (m ? m[1] : v).replace(/^#/, "").trim();
      if (c) accounts.get(k)!.channels.add(c);
    }
  }
  return accounts;
}

// Looks up names for new channel IDs, and IDs for channel names. "?" means Slack can't find the ID.
async function resolveChannels(accounts: Map<string, { channels: Set<string> }>, knownIds: Set<string>) {
  const byId = new Map<string, string>(), idByName = new Map<string, string>(), wantNames = new Set<string>();
  for (const a of accounts.values()) for (const c of a.channels) {
    if (isChannelId(c)) { if (!knownIds.has(c)) byId.set(c, ""); } else wantNames.add(c.toLowerCase());
  }
  for (const id of byId.keys()) {
    try { byId.set(id, (await slack("conversations.info", { channel: id })).channel.name); } catch { byId.set(id, "?"); }
    await sleep(1300);
  }
  let cursor = "";
  for (let page = 0; wantNames.size && page < 200 && idByName.size < wantNames.size; page++) {
    const r = await slack("conversations.list", { limit: "1000", types: "public_channel,private_channel", ...(cursor ? { cursor } : {}) });
    for (const c of r.channels) if (wantNames.has(c.name)) { idByName.set(c.name, c.id); byId.set(c.id, c.name); }
    cursor = r.response_metadata?.next_cursor;
    if (!cursor) break;
    await sleep(3000);
  }
  return { byId, idByName };
}
