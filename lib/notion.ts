// Notion helpers: query databases, read properties, build page content.

import { notionApi } from "./connections.ts";
import type { Json } from "./util.ts";

export async function queryDatabase(databaseId: string, filter?: unknown): Promise<Json[]> {
  const rows: Json[] = [];
  let cursor: string | undefined;
  do {
    const r = await notionApi("POST", `/v1/databases/${databaseId}/query`, { page_size: 100, ...(filter ? { filter } : {}), ...(cursor ? { start_cursor: cursor } : {}) });
    rows.push(...r.results);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return rows;
}

// Read a property as a plain value (text, select name, date, number, url, relation IDs).
export function prop(page: Json, name: string): any {
  const v = page.properties?.[name];
  if (!v) return undefined;
  switch (v.type) {
    case "title": case "rich_text": return v[v.type].map((x: Json) => x.plain_text).join("");
    case "select": case "status": return v[v.type]?.name;
    case "date": return v.date?.start;
    case "relation": return v.relation.map((x: Json) => x.id);
    default: return v[v.type];
  }
}

// Property values for writing.
export const text = (s: string) => ({ rich_text: rich(s) });
export const title = (s: string) => ({ title: rich(s) });
export const select = (name: string) => ({ select: { name: String(name ?? "").replace(/,/g, "").trim() } });
export const status = (name: string) => ({ status: { name } });
export const date = (iso: string) => ({ date: { start: iso.slice(0, 10) } });
export const url = (u: string) => ({ url: u });
export const number = (n: number) => ({ number: n });
export const relation = (...ids: string[]) => ({ relation: ids.map((id) => ({ id })) });

// Rich text, split into the 2000-character pieces the API allows.
export function rich(s: string, opts: { link?: string; italic?: boolean; bold?: boolean } = {}): Json[] {
  s = String(s ?? "");
  const annotations: Json = {};
  if (opts.italic) annotations.italic = true;
  if (opts.bold) annotations.bold = true;
  const parts: Json[] = [];
  for (let i = 0; i < Math.max(s.length, 1); i += 2000)
    parts.push({
      type: "text",
      text: { content: s.slice(i, i + 2000), ...(opts.link ? { link: { url: opts.link } } : {}) },
      ...(Object.keys(annotations).length ? { annotations } : {}),
    });
  return parts;
}

// Blocks for page content.
const block = (type: string, richText: Json[]) => ({ object: "block", type, [type]: { rich_text: richText } });
export const heading2 = (s: string) => block("heading_2", rich(s));
export const heading3 = (s: string) => block("heading_3", rich(s));
export const paragraph = (...parts: (string | Json[])[]) => block("paragraph", parts.flatMap((p) => (typeof p === "string" ? rich(p) : p)));
export const quote = (...parts: (string | Json[])[]) => block("quote", parts.flatMap((p) => (typeof p === "string" ? rich(p) : p)));
export const bullet = (...parts: (string | Json[])[]) => block("bulleted_list_item", parts.flatMap((p) => (typeof p === "string" ? rich(p) : p)));
export const divider = () => ({ object: "block", type: "divider", divider: {} });

// Simple markdown (headings, bullets, paragraphs) to blocks.
export function markdownBlocks(md: string): Json[] {
  return md.split("\n").filter((l) => l.trim()).map((line) => {
    const h = line.match(/^#{1,6} (.*)/);
    if (h) return heading3(h[1]);
    if (/^\s*[-*] /.test(line)) return bullet(line.replace(/^\s*[-*] /, ""));
    return paragraph(line);
  });
}

export async function createPage(databaseId: string, properties: Json, children: Json[] = []): Promise<Json> {
  const page = await notionApi("POST", "/v1/pages", { parent: { database_id: databaseId }, properties, children: children.slice(0, 100) });
  for (let i = 100; i < children.length; i += 100)
    await notionApi("PATCH", `/v1/blocks/${page.id}/children`, { children: children.slice(i, i + 100) });
  return page;
}

export const updatePage = (pageId: string, properties: Json) => notionApi("PATCH", `/v1/pages/${pageId}`, { properties });
export const getPage = (pageId: string) => notionApi("GET", `/v1/pages/${pageId}`);

export async function listChildren(blockId: string): Promise<Json[]> {
  const blocks: Json[] = [];
  let cursor: string | undefined;
  do {
    const r = await notionApi("GET", `/v1/blocks/${blockId}/children?page_size=100${cursor ? "&start_cursor=" + cursor : ""}`);
    blocks.push(...r.results);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return blocks;
}

export async function appendChildren(blockId: string, children: Json[], after?: string): Promise<Json[]> {
  const created: Json[] = [];
  let cursorAfter = after;
  for (let i = 0; i < children.length; i += 100) {
    const body: Json = { children: children.slice(i, i + 100) };
    if (cursorAfter) body.after = cursorAfter;
    const r = await notionApi("PATCH", `/v1/blocks/${blockId}/children`, body);
    const batch: Json[] = r.results ?? [];
    created.push(...batch);
    if (cursorAfter && batch.length) cursorAfter = batch[batch.length - 1].id;
  }
  return created;
}

export const deleteBlock = (blockId: string) => notionApi("DELETE", `/v1/blocks/${blockId}`);

export async function listComments(blockId: string): Promise<Json[]> {
  const comments: Json[] = [];
  let cursor: string | undefined;
  do {
    const r = await notionApi("GET", `/v1/comments?block_id=${blockId}&page_size=100${cursor ? "&start_cursor=" + cursor : ""}`);
    comments.push(...(r.results ?? []));
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return comments;
}

export async function addComment(pageId: string, body: string): Promise<Json> {
  return notionApi("POST", "/v1/comments", {
    parent: { page_id: pageId },
    rich_text: rich(body),
  });
}

export async function createSubPage(parentPageId: string, pageTitle: string, children: Json[] = []): Promise<Json> {
  const page = await notionApi("POST", "/v1/pages", {
    parent: { page_id: parentPageId },
    properties: { title: { title: rich(pageTitle) } },
    children: children.slice(0, 100),
  });
  if (children.length > 100) await appendChildren(page.id, children.slice(100));
  return page;
}

// Replaces all top-level blocks on a page with `children` (chunked to Notion's 100-block limit).
export async function replacePageBlocks(pageId: string, children: Json[]): Promise<void> {
  let cursor: string | undefined;
  const existingIds: string[] = [];
  do {
    const r = await notionApi("GET", `/v1/blocks/${pageId}/children?page_size=100${cursor ? "&start_cursor=" + cursor : ""}`);
    for (const b of r.results) existingIds.push(b.id);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);

  for (const id of existingIds) {
    await notionApi("DELETE", `/v1/blocks/${id}`);
  }
  for (let i = 0; i < children.length; i += 100) {
    await notionApi("PATCH", `/v1/blocks/${pageId}/children`, { children: children.slice(i, i + 100) });
  }
}

// A page's content as markdown (headings, lists, paragraphs, quotes, code).
export async function pageMarkdown(pageId: string): Promise<string> {
  const lines: string[] = [];
  const textOf = (b: Json) => (b[b.type]?.rich_text ?? []).map((x: Json) => {
    let t = x.plain_text;
    if (x.annotations?.code) t = "`" + t + "`";
    if (x.annotations?.bold) t = "**" + t + "**";
    return t;
  }).join("");
  async function walk(id: string, indent: string) {
    let cursor: string | undefined, n = 0;
    do {
      const r = await notionApi("GET", `/v1/blocks/${id}/children?page_size=100${cursor ? "&start_cursor=" + cursor : ""}`);
      for (const b of r.results) {
        const t = textOf(b);
        n = b.type === "numbered_list_item" ? n + 1 : 0;
        if (b.type === "heading_1") lines.push("", "# " + t);
        else if (b.type === "heading_2") lines.push("", "## " + t);
        else if (b.type === "heading_3") lines.push("", "### " + t);
        else if (b.type === "bulleted_list_item" || b.type === "to_do") lines.push(indent + "- " + t);
        else if (b.type === "numbered_list_item") lines.push(indent + `${n}. ` + t);
        else if (b.type === "quote") lines.push(indent + "> " + t);
        else if (b.type === "code") lines.push("```", b.code.rich_text.map((x: Json) => x.plain_text).join(""), "```");
        else if (b.type === "divider") lines.push("---");
        else if (t) lines.push(indent + t);
        if (b.has_children && b.type !== "child_page" && b.type !== "child_database") await walk(b.id, indent + "  ");
      }
      cursor = r.has_more ? r.next_cursor : undefined;
    } while (cursor);
  }
  await walk(pageId, "");
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
