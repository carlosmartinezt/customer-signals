// Step 1: Refresh the Customers database in Notion.
//
// Syncs Salesforce Customer accounts (and any account with an Onboarding Slack channel)
// into the Notion Customers database:
//   - Adds missing customers and their Slack channels
//   - Updates Account type, ACV, ARR, and Renewal date when they change in Salesforce
//   - Appends newly discovered Slack channels (never removes existing ones, since some are added by hand)
//   - Updates Account type for rows that Salesforce no longer lists as Customer

import { salesforce, slack, soqlList } from "../../../lib/connections.ts";
import * as N from "../../../lib/notion.ts";
import { config, log, sleep, type Json } from "../../../lib/util.ts";

type Account = {
  id: string;
  name: string;
  type: string;
  acv: number | null;
  arr: number | null;
  renewal: string | null;
  channels: Set<string>;
};

const shortId = (id: string) => String(id ?? "").slice(0, 15);
const isChannelId = (value: string) => /^[CG][A-Z0-9]{8,}$/.test(value);

export async function refreshCustomers(dryRun: boolean): Promise<string[]> {
  log("Refreshing Customers...");

  // 1. Read existing rows from the Notion Customers database.
  const rows = await N.queryDatabase(config.notion.customers);
  const rowById = new Map(rows.map((r) => [shortId(N.prop(r, "Salesforce ID")), r]));
  const getRowChannelIds = (r: Json) =>
    String(N.prop(r, "Slack channel IDs") ?? "").split(/[,\s]+/).filter(Boolean);

  // 2. Load accounts and raw Slack channel references from Salesforce.
  const accounts = await loadSalesforceAccounts();

  // 3. Resolve Slack channel names and IDs via the Slack API.
  const knownChannelIds = new Set(rows.flatMap(getRowChannelIds));
  const resolved = await resolveSlackChannels(accounts, knownChannelIds);
  const channelLabel = (id: string) => "#" + (resolved.nameById.get(id) || id);

  const unclear: string[] = [];
  let added = 0;
  let updated = 0;

  // 4. Add new rows or update existing rows in Notion.
  for (const [accountKey, account] of accounts) {
    const channelIds: string[] = [];
    for (const raw of account.channels) {
      if (isChannelId(raw)) {
        if (resolved.nameById.get(raw) !== "?") channelIds.push(raw);
      } else {
        const id = resolved.idByName.get(raw.toLowerCase());
        if (id && resolved.nameById.get(id) !== "?") channelIds.push(id);
        else unclear.push(`${account.name}: "${raw}"`);
      }
    }

    const existingRow = rowById.get(accountKey);

    if (!existingRow) {
      // Only add non-Customer accounts if they have at least one valid Slack channel.
      if (account.type !== "Customer" && !channelIds.length) continue;

      log(`  add ${account.name} (${account.type})${channelIds.length ? " " + channelIds.map(channelLabel).join(", ") : ""}`);
      added++;

      if (!dryRun) {
        const props: Json = {
          Customer: N.title(account.name),
          "Salesforce ID": N.text(account.id),
          "Account type": N.select(account.type || "Customer"),
          "Slack channel IDs": N.text(channelIds.join(", ")),
          "Slack channels": N.text(channelIds.map(channelLabel).join(", ")),
        };
        if (account.acv != null) props.ACV = N.number(account.acv);
        if (account.arr != null) props.ARR = N.number(account.arr);
        if (account.renewal) props["Renewal date"] = N.date(account.renewal);
        await N.createPage(config.notion.customers, props);
      }
      continue;
    }

    const existingIds = getRowChannelIds(existingRow);
    const newIds = channelIds.filter((id) => !existingIds.includes(id));
    const props: Json = {};

    if (account.type && N.prop(existingRow, "Account type") !== account.type) {
      props["Account type"] = N.select(account.type);
    }
    if (account.acv != null && N.prop(existingRow, "ACV") !== account.acv) {
      props.ACV = N.number(account.acv);
    }
    if (account.arr != null && N.prop(existingRow, "ARR") !== account.arr) {
      props.ARR = N.number(account.arr);
    }
    if (account.renewal && N.prop(existingRow, "Renewal date") !== account.renewal) {
      props["Renewal date"] = N.date(account.renewal);
    }
    if (newIds.length) {
      props["Slack channel IDs"] = N.text([...existingIds, ...newIds].join(", "));
      props["Slack channels"] = N.text(
        [N.prop(existingRow, "Slack channels"), ...newIds.map(channelLabel)].filter(Boolean).join(", "),
      );
    }

    if (!Object.keys(props).length) continue;

    log(`  update ${account.name}: ${Object.keys(props).join(", ")}`);
    updated++;
    if (!dryRun) await N.updatePage(existingRow.id, props);
  }

  // 5. Update Notion rows still marked Customer that Salesforce no longer lists as Customer.
  const noLongerCustomers = rows.filter(
    (r) => !accounts.has(shortId(N.prop(r, "Salesforce ID"))) && N.prop(r, "Account type") === "Customer",
  );
  if (noLongerCustomers.length) {
    const sfIds = soqlList(noLongerCustomers.map((r) => N.prop(r, "Salesforce ID")));
    const currentAccounts = await salesforce(`SELECT Id, Name, Type FROM Account WHERE Id IN (${sfIds})`);
    for (const account of currentAccounts) {
      if (!account.Type || account.Type === "Customer") continue;
      log(`  update ${account.Name}: ${account.Type}`);
      updated++;
      if (!dryRun) {
        await N.updatePage(rowById.get(shortId(account.Id)).id, { "Account type": N.select(account.Type) });
      }
    }
  }

  log(`Customers: ${accounts.size} accounts checked, ${added} added, ${updated} updated${dryRun ? " (dry run, nothing saved)" : ""}.`);
  if (unclear.length) {
    log(`Unclear Slack channels (name not found in Slack):\n${unclear.map((u) => "  - " + u).join("\n")}`);
  }
  return unclear;
}

// Fetches all Salesforce Customer accounts, plus any account that has an Onboarding Slack channel.
async function loadSalesforceAccounts(): Promise<Map<string, Account>> {
  const accounts = new Map<string, Account>();

  const customers = await salesforce(
    `SELECT Id, Name, Type, Associated_ACV__c, Associated_ARR__c, Renewal_Date__c
     FROM Account WHERE Type = 'Customer'`,
  );
  for (const a of customers) {
    accounts.set(shortId(a.Id), {
      id: a.Id,
      name: a.Name,
      type: a.Type,
      acv: a.Associated_ACV__c ?? null,
      arr: a.Associated_ARR__c ?? null,
      renewal: a.Renewal_Date__c ?? null,
      channels: new Set(),
    });
  }

  const onboardingRecords = await salesforce(
    `SELECT Account__c, Account__r.Name, Account__r.Type, Account__r.Associated_ACV__c,
            Account__r.Associated_ARR__c, Account__r.Renewal_Date__c, Customer_Slack_Channel_Name__c
     FROM Onboarding__c WHERE Customer_Slack_Channel_Name__c != null`,
  );
  for (const record of onboardingRecords) {
    const k = shortId(record.Account__c);
    if (!accounts.has(k)) {
      accounts.set(k, {
        id: record.Account__c,
        name: record.Account__r?.Name,
        type: record.Account__r?.Type,
        acv: record.Account__r?.Associated_ACV__c ?? null,
        arr: record.Account__r?.Associated_ARR__c ?? null,
        renewal: record.Account__r?.Renewal_Date__c ?? null,
        channels: new Set(),
      });
    }
    for (const part of String(record.Customer_Slack_Channel_Name__c).split(/[\s,;]+/)) {
      const linkMatch = part.match(/channel=([^&\s]+)/) || part.match(/archives\/([A-Z0-9]+)/);
      const cleaned = (linkMatch ? linkMatch[1] : part).replace(/^#/, "").trim();
      if (cleaned) accounts.get(k)!.channels.add(cleaned);
    }
  }

  return accounts;
}

// Looks up Slack channel names for new channel IDs, and channel IDs for channel names.
// A "?" entry means Slack could not find that channel ID.
async function resolveSlackChannels(accounts: Map<string, Account>, knownIds: Set<string>) {
  const nameById = new Map<string, string>();
  const idByName = new Map<string, string>();
  const namesToFind = new Set<string>();

  for (const account of accounts.values()) {
    for (const raw of account.channels) {
      if (isChannelId(raw)) {
        if (!knownIds.has(raw)) nameById.set(raw, "");
      } else {
        namesToFind.add(raw.toLowerCase());
      }
    }
  }

  for (const id of nameById.keys()) {
    try {
      const info = await slack("conversations.info", { channel: id });
      nameById.set(id, info.channel.name);
    } catch {
      nameById.set(id, "?");
    }
    await sleep(1300);
  }

  let cursor = "";
  for (let page = 0; namesToFind.size && page < 200 && idByName.size < namesToFind.size; page++) {
    const response = await slack("conversations.list", {
      limit: "1000",
      types: "public_channel,private_channel",
      ...(cursor ? { cursor } : {}),
    });
    for (const ch of response.channels) {
      if (namesToFind.has(ch.name)) {
        idByName.set(ch.name, ch.id);
        nameById.set(ch.id, ch.name);
      }
    }
    cursor = response.response_metadata?.next_cursor;
    if (!cursor) break;
    await sleep(3000);
  }

  return { nameById, idByName };
}
