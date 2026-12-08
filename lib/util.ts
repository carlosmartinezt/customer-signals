// Small shared helpers: config, dates, files.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Json = any;
export type Pilot = { name: string; salesforceId: string; active: boolean };

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export const config: {
  pilots: Pilot[]; days: number; slackDays: number; model: string; backgroundModel: string;
  slackChannel: string; notion: { signals: string; analyzedCalls: string; mapping: string };
} = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));

export const log = (...a: unknown[]) => console.log(...a);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Prompt files live in prompts/. {name} placeholders are filled from vars.
export function template(file: string, vars: Record<string, string | number> = {}): string {
  let t = fs.readFileSync(path.join(ROOT, "prompts", file), "utf8");
  for (const [k, v] of Object.entries(vars)) t = t.replaceAll(`{${k}}`, String(v));
  return t;
}

// A prompt file and the date it last changed in git (today if it isn't committed yet).
export function prompt(file: string): { text: string; edited: string } {
  let edited = "";
  try { edited = execFileSync("git", ["log", "-1", "--format=%cI", "--", `prompts/${file}`], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch {}
  return { text: template(file), edited: edited || new Date().toISOString() };
}

// Dates
export const day = (iso: string) => iso.slice(0, 10);
export const fmtDay = (iso: string) =>
  new Date(iso.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
export const today = () => fmtDay(new Date().toISOString());
export const isMondayInNewYork = () =>
  new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "America/New_York" }).format(new Date()) === "Mon";

// Salesforce IDs come in 15 and 18 character forms. Compare the first 15.
export const sameAccount = (a: string, b: string) => String(a ?? "").slice(0, 15) === String(b ?? "").slice(0, 15);

export const decodeHtml = (s: string) =>
  (s ?? "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");

// Run folder: everything a run reads or produces is saved here, for debugging and for `post`.
export function newRunFolder(): string {
  const dir = path.join(os.tmpdir(), "customer-signals", new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
export function save(dir: string, file: string, data: unknown) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), typeof data === "string" ? data : JSON.stringify(data, null, 1));
}
export const load = (dir: string, file: string): Json => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
export const exists = (dir: string, file: string) => fs.existsSync(path.join(dir, file));
