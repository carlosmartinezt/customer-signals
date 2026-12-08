// Step 6b: Deterministically update the Customer Signals Notion digest page and enforce the 30-day archive.
//
// 1. Inserts each newly analyzed call at the top of the Customer Signals page under its "Week of M/D" heading
//    (most recent on top, idempotent by Gong call URL).
// 2. Moves any "Week of M/D" section older than config.archiveDays (30 days) into a monthly child page
//    under Archive (e.g. "Archive Nov 2026", created automatically if missing).
// 3. Flips Customer Signals database rows older than config.archiveDays from Active to Archived.

import * as N from "../../../lib/notion.ts";
import { config, type Json } from "../../../lib/util.ts";
import type { Saved } from "./step_5_save_to_notion.ts";

const shortDate = (iso: string) =>
  new Date(iso.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function mondayOfWeek(iso: string): Date {
  const d = new Date(iso.slice(0, 10) + "T12:00:00Z");
  const day = d.getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d;
}

function weekOfLabel(iso: string): string {
  const m = mondayOfWeek(iso);
  return `Week of ${m.getUTCMonth() + 1}/${m.getUTCDate()}`;
}

function parseWeekHeadingDate(heading: string, now = new Date()): Date | null {
  const m = heading.trim().match(/^Week of (\d{1,2})\/(\d{1,2})$/i);
  if (!m) return null;
  const month = Number(m[1]) - 1;
  const day = Number(m[2]);
  let year = now.getUTCFullYear();
  const candidate = new Date(Date.UTC(year, month, day, 12, 0, 0));
  if (candidate.getTime() - now.getTime() > 60 * 86_400_000) {
    year -= 1;
    return new Date(Date.UTC(year, month, day, 12, 0, 0));
  }
  return candidate;
}

function archivePageTitle(weekStart: Date): string {
  const month = weekStart.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return `Archive ${month} ${weekStart.getUTCFullYear()}`;
}

function blockPlainText(b: Json): string {
  const obj = b[b.type];
  if (!obj) return "";
  if (b.type === "child_page") return obj.title ?? "";
  return (obj.rich_text ?? []).map((t: Json) => t.plain_text ?? "").join("");
}

function blockUrls(b: Json): string[] {
  const obj = b[b.type];
  if (!obj?.rich_text) return [];
  return obj.rich_text.map((t: Json) => t.href || t.text?.link?.url).filter(Boolean);
}

function cloneBlockForAppend(b: Json): Json | null {
  const type = b.type;
  if (type === "divider") return N.divider();
  const supported = new Set([
    "heading_1",
    "heading_2",
    "heading_3",
    "paragraph",
    "bulleted_list_item",
    "numbered_list_item",
    "quote",
  ]);
  if (!supported.has(type)) return null;
  const richText = (b[type]?.rich_text ?? []).map((t: Json) => {
    const text: Json = { content: t.plain_text ?? "" };
    const link = t.href || t.text?.link?.url;
    if (link) text.link = { url: link };
    const copy: Json = { type: "text", text };
    if (t.annotations) copy.annotations = t.annotations;
    return copy;
  });
  return { object: "block", type, [type]: { rich_text: richText } };
}

function buildCallBlocks(saved: Saved): Json[] {
  const blocks: Json[] = [
    N.heading3(saved.call.customer),
    N.paragraph(
      "Sources: ",
      N.rich(`${shortDate(saved.call.started)} ${saved.call.title}`, { link: saved.call.url }),
    ),
  ];

  for (const s of saved.signals) {
    blocks.push(
      N.bullet(
        N.rich(s.title, { bold: true, link: s.url }),
        s.one_liner ? `: ${s.one_liner}` : "",
      ),
    );
  }
  return blocks;
}

export async function updateNotionDigest(
  results: Saved[],
  dryRun: boolean,
): Promise<{ addedCalls: number; archivedWeeks: number; archivedDbSignals: number }> {
  const digestPageId: string | undefined = config.notion.digestPage;
  const archiveDays: number = config.archiveDays ?? 30;
  let addedCalls = 0;
  let archivedWeeks = 0;

  if (digestPageId) {
    const blocks = await N.listChildren(digestPageId);
    const resourcesIdx = blocks.findIndex(
      (b) => b.type === "heading_2" && blockPlainText(b).trim().toLowerCase() === "resources",
    );
    const topBlocks = resourcesIdx >= 0 ? blocks.slice(0, resourcesIdx) : blocks;

    // Anchor right before the first heading_2 (intro paragraph at top of page).
    const firstH2Idx = topBlocks.findIndex((b) => b.type === "heading_2");
    const introAnchorId =
      firstH2Idx > 0
        ? topBlocks[firstH2Idx - 1].id
        : firstH2Idx === -1 && topBlocks.length
          ? topBlocks[topBlocks.length - 1].id
          : undefined;

    const existingUrls = new Set(topBlocks.flatMap(blockUrls));
    const weekHeadingIds = new Map<string, string>();
    for (const b of topBlocks) {
      if (b.type === "heading_2") {
        const text = blockPlainText(b).trim();
        if (/^Week of \d{1,2}\/\d{1,2}$/i.test(text)) weekHeadingIds.set(text.toLowerCase(), b.id);
      }
    }

    // Sort oldest -> newest so inserting at the top leaves the most recent call first.
    const callsToAdd = results
      .filter((r) => r.signals.length > 0 && !existingUrls.has(r.call.url))
      .sort((a, b) => a.call.started.localeCompare(b.call.started));

    for (const saved of callsToAdd) {
      const label = weekOfLabel(saved.call.started);
      const key = label.toLowerCase();
      const callBlocks = buildCallBlocks(saved);
      if (!dryRun) {
        const existingHeadingId = weekHeadingIds.get(key);
        if (existingHeadingId) {
          await N.appendChildren(digestPageId, callBlocks, existingHeadingId);
        } else {
          const inserted = await N.appendChildren(
            digestPageId,
            [N.heading2(label), ...callBlocks],
            introAnchorId,
          );
          if (inserted[0]?.id) weekHeadingIds.set(key, inserted[0].id);
        }
      }
      addedCalls++;
    }

    // Rolling 30-day archive: move any "Week of M/D" section older than archiveDays into its monthly archive page.
    if (!dryRun) {
      const refreshed = await N.listChildren(digestPageId);
      const resIdx = refreshed.findIndex(
        (b) => b.type === "heading_2" && blockPlainText(b).trim().toLowerCase() === "resources",
      );
      const activeSlice = resIdx >= 0 ? refreshed.slice(0, resIdx) : refreshed;
      const archivePages = new Map<string, string>();
      for (const b of refreshed) {
        if (b.type === "child_page") archivePages.set(blockPlainText(b).trim().toLowerCase(), b.id);
      }

      const sections: { label: string; weekStart: Date; blocks: Json[] }[] = [];
      let current: { label: string; weekStart: Date; blocks: Json[] } | null = null;
      for (const b of activeSlice) {
        if (b.type === "heading_2") {
          const label = blockPlainText(b).trim();
          const weekStart = parseWeekHeadingDate(label);
          if (weekStart) {
            current = { label, weekStart, blocks: [b] };
            sections.push(current);
          } else {
            current = null;
          }
        } else if (current) {
          current.blocks.push(b);
        }
      }

      const cutoff = Date.now() - archiveDays * 86_400_000;
      for (const section of sections) {
        if (section.weekStart.getTime() >= cutoff) continue;
        const targetTitle = archivePageTitle(section.weekStart);
        let targetId = archivePages.get(targetTitle.toLowerCase());
        const cloned = section.blocks.map(cloneBlockForAppend).filter(Boolean) as Json[];
        if (!targetId) {
          const created = await N.createSubPage(digestPageId, targetTitle, cloned);
          targetId = created.id;
          archivePages.set(targetTitle.toLowerCase(), targetId!);
        } else if (cloned.length) {
          await N.appendChildren(targetId, cloned);
        }
        for (const b of section.blocks) await N.deleteBlock(b.id);
        archivedWeeks++;
      }
    }
  }

  // Auto-archive Customer Signals database rows older than archiveDays.
  const archivedDbSignals = await archiveOldSignals(archiveDays, dryRun);
  return { addedCalls, archivedWeeks, archivedDbSignals };
}

async function archiveOldSignals(archiveDays: number, dryRun: boolean): Promise<number> {
  const cutoffIso = new Date(Date.now() - archiveDays * 86_400_000).toISOString();
  const rows = await N.queryDatabase(config.notion.signals, {
    and: [
      { timestamp: "created_time", created_time: { before: cutoffIso } },
      { property: "Status", select: { does_not_equal: "Archived" } },
    ],
  });

  if (!dryRun) {
    for (const row of rows) {
      await N.updatePage(row.id, { Status: N.select("Archived") });
    }
  }
  return rows.length;
}
