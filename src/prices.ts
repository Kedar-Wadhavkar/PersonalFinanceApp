/* =========================================================================
prices.ts
Daily closing prices of every holding (and the NIFTY50 index), from the CSV
files in data/prices/ of the repository.

The files are part of the app itself (bundled at build time, loaded the first
time a page needs them), so they are there on the live site, offline and in
the one-file preview, without picking a file. To add or correct prices:
change or add a CSV in data/prices/ and push; the site is rebuilt.

File layout (one or more files, joined by date):
  Date, NIFTY50, <holding>, <holding>, ...
  - Date as dd-mm-yyyy (dd/mm/yyyy and yyyy-mm-dd also work), one row per
    trading day; weekends and holidays are simply missing.
  - Each column heading is a Holding name exactly as in the orders file
    (upper/lower case, spaces and punctuation are ignored when matching).
  - A blank cell, 0, NaN or "-" means "no price that day". Pages carry the
    last known price forward.
  - When two files have a price for the same day and holding, the file whose
    name sorts last wins.
  Prices are taken as they are: splits, mergers and renames are already
  handled in the files (and in the orders file) by their owner.
========================================================================= */

export interface PriceTable {
  /** Trading days, oldest first, "YYYY-MM-DD" */
  dates: string[];
  /** Column heading -> closing price per day (NaN = no price that day) */
  cols: Map<string, Float64Array>;
  /** The files read, by name */
  files: string[];
}

/** Lower case letters and digits only: "NIFTY 50" -> "nifty50" */
export const priceKey = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const NIFTY_KEYS = ["nifty50", "nifty", "nifty50index", "niftyindex"];

/* ------------ Reading one CSV ------------ */

// One CSV line -> its cells (quotes may hold commas, "" is a quote)
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** "14-03-2025", "14/03/2025" or "2025-03-14" -> "2025-03-14"; anything else -> null */
export function priceDate(text: string): string | null {
  const s = text.trim();
  let m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  let y: number, mo: number, d: number;
  if (m) [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else {
    m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
    if (!m) return null;
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}

/** A price cell -> the price, or NaN for "no price" (blank, 0, NaN, -, text) */
export function priceValue(text: string): number {
  const s = text.trim().replace(/,/g, "");
  if (!s) return NaN;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

export interface PriceFile {
  name: string;
  text: string;
}

/** Reads the files and joins them by date (see the top of this file). */
export function buildPriceTable(files: PriceFile[]): PriceTable {
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
  const byDate = new Map<string, Map<string, number>>();
  const headings: string[] = [];
  for (const f of sorted) {
    const lines = f.text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
    if (!lines.length) continue;
    const head = splitCsvLine(lines[0]!).map((h) => h.trim());
    head.forEach((h, i) => {
      if (i > 0 && h && !headings.includes(h)) headings.push(h);
    });
    for (let r = 1; r < lines.length; r++) {
      const cells = splitCsvLine(lines[r]!);
      const date = priceDate(cells[0] ?? "");
      if (!date) continue;
      let day = byDate.get(date);
      if (!day) byDate.set(date, (day = new Map()));
      for (let c = 1; c < head.length; c++) {
        const v = priceValue(cells[c] ?? "");
        if (head[c] && !Number.isNaN(v)) day.set(head[c]!, v);
      }
    }
  }
  const dates = [...byDate.keys()].sort();
  const cols = new Map<string, Float64Array>();
  for (const h of headings) {
    const arr = new Float64Array(dates.length).fill(NaN);
    dates.forEach((d, i) => {
      const v = byDate.get(d)!.get(h);
      if (v !== undefined) arr[i] = v;
    });
    cols.set(h, arr);
  }
  return { dates, cols, files: sorted.map((f) => f.name.replace(/^.*\//, "")) };
}

/* ------------ Looking things up ------------ */

/** The price column of a holding: same heading, else same letters and digits. */
export function priceColumn(t: PriceTable, holding: string): Float64Array | null {
  const exact = t.cols.get(holding);
  if (exact) return exact;
  const k = priceKey(holding);
  for (const [h, arr] of t.cols) if (priceKey(h) === k) return arr;
  return null;
}

/** The NIFTY50 column, if the files have one. */
export function niftyColumn(t: PriceTable): Float64Array | null {
  for (const [h, arr] of t.cols) if (NIFTY_KEYS.includes(priceKey(h))) return arr;
  return null;
}

/** Is this heading the index (not a holding)? */
export const isNiftyHeading = (h: string): boolean => NIFTY_KEYS.includes(priceKey(h));

/** Index of the last trading day on or before `iso` (-1 if none). */
export function dayIndexAtOrBefore(t: PriceTable, iso: string): number {
  let lo = 0;
  let hi = t.dates.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t.dates[mid]! <= iso) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Last known price on or before day index `i` (carried forward), or null. */
export function priceAtOrBefore(col: Float64Array, i: number): number | null {
  for (let k = Math.min(i, col.length - 1); k >= 0; k--) if (!Number.isNaN(col[k]!)) return col[k]!;
  return null;
}

/* ------------ Loading ------------ */

// Bundled at build time; each file is its own lazy chunk (one script in the preview)
const SOURCES = import.meta.glob("../data/prices/*.csv", { query: "?raw", import: "default" }) as Record<string, () => Promise<string>>;

let table: PriceTable | null = null;
let loading: Promise<PriceTable | null> | null = null;

/** The price table once loaded (null before, or without price files). */
export function getPrices(): PriceTable | null {
  return table;
}

/** For tests and callers that already have a table. */
export function setPrices(value: PriceTable | null): void {
  table = value;
  loading = Promise.resolve(value);
}

/** Loads the price files once; later calls get the same promise. */
export function loadPrices(): Promise<PriceTable | null> {
  if (loading) return loading;
  const entries = Object.entries(SOURCES);
  loading = entries.length
    ? Promise.all(entries.map(async ([name, get]) => ({ name, text: await get() })))
        .then((files) => {
          table = buildPriceTable(files);
          return table.dates.length ? table : (table = null);
        })
        .catch(() => (table = null))
    : Promise.resolve(null);
  return loading;
}
