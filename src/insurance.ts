import { CONFIG } from "./config";
import { excelDate, parseAmount } from "./cellValues";
import { monthIndex, monthName } from "./insights";
import { keywordRe, loansSummary } from "./loans";
import { mkDate } from "./market";
import { moduleData } from "./modules";
import { activePage, shortMonth, showPage } from "./overview";
import { currencySymbol } from "./settings";
import { activeCurrency, setActiveCurrency } from "./state";
import type { SheetGrid, SheetMatrix, Transaction } from "./types";
import { $, emptyCardHtml, esc, money, moneyShort, roundCents, setMoneyCurrency, todayIso } from "./utils";

/* =========================================================================
insurance.ts
The Insurance page (#insurancePage): what you are covered for, what the
premiums cost and when the cover ends.

Reads the "Insurance" sheet, two tables found by their HEADINGS (they may
sit side by side on the same rows, with empty columns between them):
  - Policies: Policy | Sum assured | Premium | Start, optional Insurer,
    Type, Keyword, Expense category, Frequency (Yearly, Half-yearly,
    Quarterly, Monthly), Premium years, Cover years.
    Premium years and Cover years both empty = a one-year cover that is
    renewed (health). The Premium is the current one.
  - Riders: Policy | Rider | Cover, optional Cover years. Linked to a
    policy by its exact name; a rider's cost is inside the policy premium.

Premiums paid are rows of the Expense sheet whose Particulars hold the
policy's Keyword (whole words, any letter case) and, when the policy names
an Expense category, are in that category. Rows of those categories
without any keyword are listed under Insights.
========================================================================= */

/* ------------ Reading the sheet ------------ */

export interface Rider {
  policy: string;
  rider: string;
  cover: number;
  coverYears: number | null;
}

export interface Policy {
  policy: string;
  insurer: string;
  type: string;
  keyword: string;
  category: string;
  sumAssured: number;
  premium: number;
  /** Months between premiums */
  every: number;
  /** "YYYY-MM-DD" */
  start: string;
  premiumYears: number | null;
  coverYears: number | null;
  riders: Rider[];
}

export interface InsuranceData {
  policies: Policy[];
  /** Riders whose Policy matches no policy */
  orphanRiders: Rider[];
  sheetNames: string[];
  skipped: number;
}

let insuranceData: InsuranceData | null = null;
export function setInsuranceData(value: InsuranceData | null): void {
  insuranceData = value;
}
export function hasInsuranceData(): boolean {
  return !!insuranceData && insuranceData.policies.length > 0;
}

const norm = (s: unknown): string => String(s ?? "").toLowerCase().replace(/[^a-z0-9%&]/g, "");
const has = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== "";

interface Table {
  row: number;
  cols: Record<string, number>;
}

/**
 * Every table in the top rows whose headings hold all `needed` keys. A table
 * is a run of headings up to an empty cell, so several can share a row.
 */
export function findTables(grid: SheetGrid, needed: string[]): Table[] {
  const out: Table[] = [];
  for (let r = 0; r < Math.min(5, grid.length); r++) {
    const row = grid[r] || [];
    for (let c = 0; c < row.length; c++) {
      if (!has(row[c])) continue;
      const cols: Record<string, number> = {};
      let j = c;
      for (; j < row.length && has(row[j]); j++) {
        const k = norm(row[j]);
        if (k && cols[k] === undefined) cols[k] = j;
      }
      c = j;
      if (needed.every((n) => n.split("|").some((alt) => cols[alt] !== undefined))) out.push({ row: r, cols });
    }
    if (out.length) break;
  }
  return out;
}

const num = (v: unknown): number | null => {
  if (!has(v)) return null;
  const n = parseAmount(v);
  return n !== null && Number.isFinite(n) ? n : null;
};

/** Months between premiums, from the Frequency text (default yearly). */
export function frequencyMonths(text: string): number {
  const t = text.toLowerCase();
  if (/half|semi|6/.test(t)) return 6;
  if (/quarter|3/.test(t)) return 3;
  if (/month/.test(t)) return 1;
  return 12;
}

export function parseInsurance(sheets: SheetMatrix[]): InsuranceData | null {
  const policies: Policy[] = [];
  const riders: Rider[] = [];
  const sheetNames: string[] = [];
  let skipped = 0;
  for (const { name, grid } of sheets) {
    const pTables = findTables(grid, ["policy", "sumassured", "premium", "start|startdate"]);
    const rTables = findTables(grid, ["policy", "rider", "cover|sumassured"]);
    if (!pTables.length && !rTables.length) continue;
    sheetNames.push(name);
    const read = (t: Table, each: (get: (...keys: string[]) => unknown, row: (string | number)[]) => void) => {
      for (let r = t.row + 1; r < grid.length; r++) {
        const row = grid[r];
        if (!row) continue;
        const get = (...keys: string[]) => {
          const i = keys.map((k) => t.cols[k]).find((x) => x !== undefined);
          return i === undefined ? undefined : row[i];
        };
        if (!Object.values(t.cols).some((i) => has(row[i]))) continue;
        each(get, row);
      }
    };
    const txt = (v: unknown) => String(v ?? "").trim();
    for (const t of pTables)
      read(t, (get) => {
        const policy = txt(get("policy"));
        const sumAssured = num(get("sumassured"));
        const premium = num(get("premium"));
        const d = excelDate(get("start", "startdate"));
        if (!policy || sumAssured === null || premium === null || !d) {
          skipped++;
          return;
        }
        const py = num(get("premiumyears"));
        const cy = num(get("coveryears"));
        policies.push({
          policy,
          insurer: txt(get("insurer")),
          type: txt(get("type")) || "Other",
          keyword: txt(get("keyword")),
          category: txt(get("expensecategory", "category")),
          sumAssured,
          premium,
          every: frequencyMonths(txt(get("frequency"))),
          start: d.toISOString().slice(0, 10),
          premiumYears: py && py > 0 ? py : null,
          coverYears: cy && cy > 0 ? cy : null,
          riders: [],
        });
      });
    for (const t of rTables)
      read(t, (get) => {
        const policy = txt(get("policy"));
        const rider = txt(get("rider"));
        const cover = num(get("cover", "sumassured"));
        if (!policy || !rider || cover === null) {
          skipped++;
          return;
        }
        const cy = num(get("coveryears"));
        riders.push({ policy, rider, cover, coverYears: cy && cy > 0 ? cy : null });
      });
  }
  if (!sheetNames.length) return null;
  const orphanRiders: Rider[] = [];
  for (const r of riders) {
    const p = policies.find((x) => x.policy.trim().toLowerCase() === r.policy.trim().toLowerCase());
    if (p) p.riders.push(r);
    else orphanRiders.push(r);
  }
  return { policies, orphanRiders, sheetNames, skipped };
}

/* ------------ Working out each policy ------------ */

/** "YYYY-MM-DD" plus n months (the day is kept, or the month's last day). */
export function addMonths(iso: string, n: number): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1 + n;
  const d = Number(iso.slice(8, 10));
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10);
}

const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;

export interface PremiumPayment {
  date: string;
  particular: string;
  amount: number;
}

export interface PolicyResult {
  p: Policy;
  color: string;
  kind: "life" | "health" | "other";
  renewable: boolean;
  payments: PremiumPayment[];
  paid: number;
  /** Number of premiums on the plan (null: renewed every year) */
  planned: number | null;
  /** Premiums due up to today */
  dueSoFar: number;
  /** Due but without an Expense row */
  missing: number;
  /** Next premium date, null when no more premiums */
  next: string | null;
  lastPremium: string | null;
  coverEnd: string;
  /** 0..1 share of the cover term still to run */
  timeLeft: number;
  active: boolean;
  /** Premiums in a year at the current premium */
  yearly: number;
  /** Last payment vs the one before, when they differ */
  change: { from: number; to: number } | null;
}

export interface InsuranceSummary {
  policies: PolicyResult[];
  untagged: PremiumPayment[];
  orphanRiders: Rider[];
  today: string;
}

const COLORS = ["#0891b2", "#7c3aed", "#0f766e", "#ca8a04", "#db2777", "#2563eb", "#475569"];
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function computeInsurance(data: Pick<InsuranceData, "policies" | "orphanRiders">, expense: Transaction[], today: string): InsuranceSummary {
  const list = data.policies.map((p, i) => ({ p, re: p.keyword ? keywordRe(p.keyword) : null, color: COLORS[i % COLORS.length]!, payments: [] as PremiumPayment[] }));
  const cats = new Set(data.policies.map((p) => p.category.toLowerCase()).filter(Boolean));
  const untagged: PremiumPayment[] = [];
  const sorted = [...expense].sort((a, b) => (a.Date < b.Date ? -1 : a.Date > b.Date ? 1 : 0));
  for (const t of sorted) {
    if (t.Date > today) continue;
    const pay: PremiumPayment = { date: t.Date, particular: t.Particular, amount: t.Amount };
    const hit = list.find((x) => x.re && (!x.p.category || same(x.p.category, t.Category)) && x.re.test(t.Particular));
    if (hit) hit.payments.push(pay);
    else if (cats.has(t.Category.trim().toLowerCase())) untagged.push(pay);
  }

  const policies = list.map(({ p, color, payments }): PolicyResult => {
    const renewable = p.premiumYears === null && p.coverYears === null;
    const perYear = 12 / p.every;
    const planned = p.premiumYears !== null ? Math.round(p.premiumYears * perYear) : null;
    let dueSoFar = 0;
    while ((planned === null || dueSoFar < planned) && addMonths(p.start, dueSoFar * p.every) <= today) dueSoFar++;
    const next = planned !== null && dueSoFar >= planned ? null : addMonths(p.start, dueSoFar * p.every);
    const lastPremium = planned !== null ? addMonths(p.start, (planned - 1) * p.every) : null;
    const coverEnd = p.coverYears !== null ? addMonths(p.start, Math.round(p.coverYears * 12)) : renewable ? (next ?? today) : addMonths(p.start, Math.round((p.premiumYears ?? 1) * 12));
    const from = renewable ? addMonths(coverEnd, -12) : p.start;
    const total = days(from, coverEnd);
    const timeLeft = total > 0 ? Math.max(0, Math.min(1, days(today, coverEnd) / total)) : 0;
    const paid = roundCents(payments.reduce((a, x) => a + x.amount, 0));
    const last = payments[payments.length - 1];
    const prev = payments[payments.length - 2];
    const kind = /term|life/i.test(p.type) ? "life" : /health|medi|hospital/i.test(p.type) ? "health" : "other";
    return {
      p,
      color,
      kind,
      renewable,
      payments,
      paid,
      planned,
      dueSoFar,
      missing: p.keyword ? Math.max(0, dueSoFar - payments.length) : 0,
      next,
      lastPremium,
      coverEnd,
      timeLeft,
      active: coverEnd > today && p.start <= today,
      yearly: roundCents(p.premium * perYear),
      change: last && prev && Math.abs(last.amount - prev.amount) >= 0.5 ? { from: prev.amount, to: last.amount } : null,
    };
  });
  return { policies, untagged, orphanRiders: data.orphanRiders, today };
}

export function insuranceSummary(): InsuranceSummary | null {
  if (!insuranceData) return null;
  return computeInsurance(insuranceData, moduleData.expense?.records || [], todayIso());
}

/* ------------ Drawing ------------ */

const POS = "ov-pos";
const NEG = "ov-neg";
const L = (v: number) => moneyShort(v);
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const riderEnd = (r: Rider, x: PolicyResult) => (r.coverYears !== null ? addMonths(x.p.start, Math.round(r.coverYears * 12)) : x.coverEnd);

function line(name: string, note: string, value: string, cls = "", strong = false): string {
  return `<div class="nw-line${strong ? " nw-total" : ""}"><span>${esc(name)}</span><span class="small">${esc(note)}</span><b class="${cls}">${esc(value)}</b></div>`;
}

function bar(label: string, value: string, share: number, color: string): string {
  return `<div class="in-bar"><div class="in-bar-row small"><span>${esc(label)}</span><b>${esc(value)}</b></div><span class="nw-track"><span style="width:${(Math.max(0, Math.min(1, share)) * 100).toFixed(1)}%;background:${color}"></span></span></div>`;
}

function coverText(x: PolicyResult): string {
  return [L(x.p.sumAssured), ...x.p.riders.map((r) => `${L(r.cover)} ${r.rider.toLowerCase()}`)].join(" + ");
}

function policyCard(x: PolicyResult, today: string): string {
  const p = x.p;
  const tag = x.renewable ? "renews every year" : `${p.every === 12 ? "yearly" : `every ${plural(p.every, "month")}`} premium · cover till ${monthName(monthIndex(x.coverEnd))}`;
  const bars = x.renewable
    ? bar("Until renewal", x.next ? `${Math.max(0, Math.ceil(days(today, x.next) / 30.44))} months` : "–", x.timeLeft, "#0f766e")
    : (x.planned !== null && p.keyword ? bar("Premiums paid", `${x.payments.length} of ${x.planned} · ${pct(x.payments.length / x.planned)}`, x.payments.length / x.planned, x.color) : "") +
      bar("Time left of the cover", pct(x.timeLeft), x.timeLeft, "#0f766e");
  const riders = p.riders
    .map((r) => line(`+ ${r.rider}`, riderEnd(r, x) !== x.coverEnd ? `rider · till ${monthName(monthIndex(riderEnd(r, x)))}` : "rider · inside the premium", L(r.cover)))
    .join("");
  const lines = x.renewable
    ? [
        line("Insured since", "", mkDate(p.start)),
        line("Renews", money(p.premium), x.next ? mkDate(x.next) : "–", "", true),
        p.keyword ? line("Paid so far", plural(x.payments.length, "premium"), money(x.paid)) : "",
        x.change ? line("Last renewal", `was ${money(x.change.from)}`, `${x.change.to > x.change.from ? "+" : ""}${pct(x.change.to / x.change.from - 1)}`, x.change.to > x.change.from ? NEG : POS) : "",
      ]
    : [
        line("Started", "", mkDate(p.start)),
        line("Next premium", money(p.premium), x.next ? mkDate(x.next) : "All paid", "", true),
        x.lastPremium ? line("Premiums end", x.planned !== null ? `${plural(x.planned, "premium")}` : "", monthName(monthIndex(x.lastPremium))) : "",
        line("Cover ends", p.coverYears !== null ? `${p.coverYears} years` : "", monthName(monthIndex(x.coverEnd))),
        p.keyword ? line("Paid so far", plural(x.payments.length, "premium"), money(x.paid)) : "",
        x.planned !== null ? line("All premiums", `${x.planned} × ${money(p.premium)}`, L(p.premium * x.planned)) : "",
      ];
  return `<section class="card ln-card"><div class="ln-head"><span class="ov-sw" style="background:${x.color}"></span><b>${esc(p.policy)}</b>${p.insurer ? `<span class="small"> · ${esc(p.insurer)}</span>` : ""}<span class="ln-tag">${esc(tag)}</span></div>
    <div class="small">${esc(p.type)} · cover ${esc(coverText(x))}</div>
    <div class="in-bars">${bars}</div>
    <div class="nw-bridge">${lines.join("")}${riders}</div></section>`;
}

function premiumBars(s: InsuranceSummary): string {
  const nowM = monthIndex(s.today);
  const months: number[] = [];
  for (let m = nowM + 1; m <= nowM + 12; m++) months.push(m);
  const due = (x: PolicyResult, m: number) => {
    if (!x.active && !x.renewable) return 0;
    for (let k = 0; ; k++) {
      if (x.planned !== null && k >= x.planned) return 0;
      const d = monthIndex(addMonths(x.p.start, k * x.p.every));
      if (d === m) return x.p.premium;
      if (d > m) return 0;
    }
  };
  const vals = months.map((m) => s.policies.map((x) => ({ x, v: due(x, m) })).filter((e) => e.v > 0));
  const totals = vals.map((list) => list.reduce((a, e) => a + e.v, 0));
  const top = Math.max(1, ...totals);
  const axis = [1, 0.75, 0.5, 0.25, 0].map((f) => `<span class="axis-val" style="top:${(1 - f) * 100}%">${f ? esc(moneyShort(top * f)) : "0"}</span>`).join("");
  const cols = months
    .map((m, i) => {
      const list = vals[i]!;
      const tip = esc(`${monthName(m)}\n${list.length ? list.map((e) => `${e.x.p.policy}: ${money(e.v)}`).join("\n") : "Nothing due"}`);
      const segs = list.map((e) => `<span class="ln-seg" style="height:${(e.v / top) * 100}%;background:${e.x.color}"></span>`).join("");
      return `<button type="button" title="${tip}" aria-label="${tip}"><span class="col-track"><span class="ln-stack">${segs}</span></span><span class="col-name"><span class="col-label">${esc(shortMonth(m))}</span></span></button>`;
    })
    .join("");
  const axisW = Math.max(34, Math.max(...[1, 0.75, 0.5, 0.25].map((f) => moneyShort(top * f).length)) * 6 + 12);
  return `<div class="bars in-premiums" style="--cols:12;--axis:${axisW}px"><div class="axis-col yaxis"><div class="axis-plot">${axis}</div></div>${cols}<div class="axis-col filler"><div class="axis-plot"></div></div></div>`;
}

function lastYearIncome(today: string): number | null {
  const inc = (moduleData.income?.records || []).filter((r) => r.Currency === CONFIG.currency);
  if (!inc.length) return null;
  const from = addMonths(today, -12);
  const v = inc.filter((r) => r.Date > from && r.Date <= today).reduce((a, r) => a + r.Amount, 0);
  return v > 0 ? v : null;
}

function insightsHtml(s: InsuranceSummary, lifeCover: number): string {
  const items: string[] = [];
  const add = (head: string, big: string, text: string, cls = "") =>
    items.push(`<div class="ln-insight"><span class="small">${esc(head)}</span><b class="${cls}">${esc(big)}</b><span class="small">${esc(text)}</span></div>`);
  const upcoming = s.policies.filter((x) => x.next && x.active).sort((a, b) => (a.next! < b.next! ? -1 : 1));
  if (upcoming.length) {
    const x = upcoming[0]!;
    add("Next premium", mkDate(x.next!), `${money(x.p.premium)} for ${x.p.policy}.`);
  }
  for (const x of s.policies) {
    if (x.missing) add(x.p.policy, `${plural(x.missing, "premium")} not found`, `due since ${mkDate(x.p.start)} with no Expense row holding "${x.p.keyword}"${x.p.category ? ` in ${x.p.category}` : ""}.`, NEG);
    if (x.change) {
      const up = x.change.to > x.change.from;
      add(x.p.policy, `${up ? "+" : ""}${pct(x.change.to / x.change.from - 1)} last premium`, `went from ${money(x.change.from)} to ${money(x.change.to)}.`, up ? NEG : POS);
    }
    if (!x.p.keyword) add(x.p.policy, "No keyword", "Premiums paid can't be counted without a Keyword.");
  }
  const income = lastYearIncome(s.today);
  if (lifeCover > 0 && income) add("Life cover vs income", `${Math.round((lifeCover / income) * 10) / 10}× yearly income`, `Life cover ÷ the last 12 months of the Income sheet (${L(income)}). A common rule of thumb is 10 to 15×.`);
  if (s.untagged.length) {
    const sum = s.untagged.reduce((a, p) => a + p.amount, 0);
    const list = s.untagged
      .slice(-5)
      .map((p) => `<li><span>${esc(mkDate(p.date))} · ${esc(p.particular || "(no particulars)")}</span><b>${esc(money(p.amount))}</b></li>`)
      .join("");
    items.push(
      `<div class="ln-insight"><span class="small">Not a premium</span><b>${esc(plural(s.untagged.length, "row"))} · ${esc(L(sum))}</b><span class="small">in the insurance categories without a policy keyword, so not counted${s.untagged.length > 5 ? ". Latest 5:" : ":"}</span><ul class="ln-list">${list}</ul></div>`,
    );
  }
  for (const r of s.orphanRiders) add("Rider not linked", r.rider, `Its Policy "${r.policy}" doesn't match any policy name in the Policies table.`, NEG);
  return items.length ? items.join("") : '<div class="small">Nothing to point out.</div>';
}

export function renderInsurance(): void {
  if (activePage !== "insurance") return;
  const body = $("inBody");
  const s = insuranceSummary();
  if (!s || !s.policies.length) {
    $("inSub").textContent = "What you are covered for, what it costs, when it ends";
    body.innerHTML = emptyCardHtml(
      "Insurance",
      "Add an Insurance sheet",
      'Add a sheet named "Insurance" with a Policies table (Policy, Insurer, Type, Keyword, Expense category, Sum assured, Premium, Frequency, Start, Premium years, Cover years) and, to its right, a Riders table (Policy, Rider, Cover, Cover years). Put the policy\'s Keyword in the Particulars of every Expense row that pays a premium.',
    );
    return;
  }
  const today = s.today;
  const d = insuranceData!;
  $("inSub").textContent = `"${d.sheetNames.join('", "')}" sheet + Expense rows with each policy's keyword${d.skipped ? ` · ${d.skipped} rows skipped (a needed column is empty)` : ""}`;

  const active = s.policies.filter((x) => x.active);
  const life = active.filter((x) => x.kind === "life");
  const health = active.filter((x) => x.kind === "health");
  const lifeCover = life.reduce((a, x) => a + x.p.sumAssured, 0);
  const lifeRiders = life.flatMap((x) => x.p.riders.filter((r) => riderEnd(r, x) > today));
  const healthCover = health.reduce((a, x) => a + x.p.sumAssured, 0);
  const yearly = active.reduce((a, x) => a + x.yearly, 0);
  const upcoming = active.filter((x) => x.next).sort((a, b) => (a.next! < b.next! ? -1 : 1));
  const loans = loansSummary();
  const owed = loans ? loans.loans.reduce((a, l) => a + l.toClear, 0) : 0;

  const cards: { label: string; dot: string; value: string; sub: string; cls: string }[] = [];
  if (life.length)
    cards.push({ label: "Life cover", dot: "#0891b2", value: L(lifeCover), sub: lifeRiders.length ? lifeRiders.map((r) => `+ ${L(r.cover)} ${r.rider.toLowerCase()}`).join(", ") : plural(life.length, "policy").replace("policys", "policies"), cls: "" });
  if (health.length) cards.push({ label: "Health cover", dot: "#7c3aed", value: L(healthCover), sub: health[0]!.next ? `renews ${mkDate(health[0]!.next)}` : "", cls: "" });
  cards.push({ label: "Premiums a year", dot: "#475569", value: money(yearly), sub: `${active.length} ${active.length === 1 ? "policy" : "policies"} in force`, cls: "" });
  cards.push(
    upcoming.length
      ? { label: "Next premium", dot: "#f97316", value: mkDate(upcoming[0]!.next!), sub: `${money(upcoming[0]!.p.premium)} · ${upcoming[0]!.p.policy}`, cls: "" }
      : { label: "Next premium", dot: "#f97316", value: "–", sub: "No premiums left", cls: "" },
  );
  if (life.length && owed > 0)
    cards.push({ label: "Cover vs loans", dot: "#0f766e", value: `${Math.floor((lifeCover / owed) * 10) / 10}×`, sub: `life cover ÷ ${L(owed)} to clear the loans`, cls: lifeCover >= owed ? POS : NEG });
  const cardsHtml = cards
    .map((c) => `<div class="card ov-kpi"><span class="small ov-kpi-label"><span class="ov-dot" style="background:${c.dot}"></span>${esc(c.label)}</span><b class="${c.cls}">${esc(c.value)}</b><span class="small">${esc(c.sub)}</span></div>`)
    .join("");

  const rows = s.policies
    .map((x) => {
      const riders = x.p.riders.map((r) => `<div class="small in-rider">+ ${esc(r.rider)} rider</div>`).join("");
      const paidCell =
        x.planned !== null && x.p.keyword
          ? `<span class="nw-track"><span style="width:${((x.payments.length / x.planned) * 100).toFixed(1)}%;background:${x.color}"></span></span><span class="small">${x.payments.length} of ${x.planned}</span>`
          : `<span class="small">${x.p.keyword ? plural(x.payments.length, "premium") : "–"}</span>`;
      const status = !x.active ? (x.coverEnd <= today ? `Ended ${mkDate(x.coverEnd)}` : `Starts ${mkDate(x.p.start)}`) : x.missing ? `${plural(x.missing, "premium")} not found` : x.next ? `${x.renewable ? "Renew" : "Next"} ${mkDate(x.next)}` : "All premiums paid";
      return `<tr><td><span class="ov-sw" style="background:${x.color}"></span>${esc(x.p.policy)}${riders}</td><td>${esc(x.p.type)}</td><td>${esc(x.p.insurer)}</td><td class="num"><b>${esc(L(x.p.sumAssured))}</b>${x.p.riders.map((r) => `<div class="small in-rider">+ ${esc(L(r.cover))}</div>`).join("")}</td><td class="num">${esc(money(x.p.premium))}<span class="small">/${x.p.every === 12 ? "yr" : x.p.every === 1 ? "mo" : `${x.p.every} mo`}</span></td><td class="ln-pcell">${paidCell}</td><td class="ln-pcell"><span class="nw-track"><span style="width:${(x.timeLeft * 100).toFixed(1)}%;background:#0f766e"></span></span><span class="small">${esc(pct(x.timeLeft))}</span></td><td class="${x.missing ? NEG : ""}">${esc(status)}</td></tr>`;
    })
    .join("");

  const cmp =
    life.length && owed > 0
      ? `<section class="card card-gap" id="inLoans">
      <div class="graphtitle"><b>Cover vs loans</b></div>
      <div class="small">Would your life cover clear what you still owe? Loans from the Loans page, what it takes to clear them today.</div>
      <div class="in-cmp">
        ${[
          ["Life cover", lifeCover, "#0891b2"],
          ["Loans to clear", owed, "#be123c"],
          ["Cover after loans", Math.max(0, lifeCover - owed), "#0f766e"],
        ]
          .map(([n, v, c]) => `<div class="in-cmp-row"><span>${esc(n)}</span><span class="nw-track"><span style="width:${(((v as number) / Math.max(lifeCover, owed)) * 100).toFixed(1)}%;background:${c}"></span></span><b>${esc(L(v as number))}</b></div>`)
          .join("")}
      </div>
      <div class="small ${lifeCover >= owed ? POS : NEG}"><b>${esc(lifeCover >= owed ? `Your cover clears every loan today and leaves ${L(lifeCover - owed)}.` : `Your cover is ${L(owed - lifeCover)} short of what you owe.`)}</b></div>
    </section>`
      : "";

  const legend = s.policies
    .filter((x) => x.active)
    .map((x) => `<span class="legend-btn"><span class="legend-swatch" style="background:${x.color}"></span>${esc(x.p.policy)}</span>`)
    .join("");

  body.innerHTML = `
    <section class="mk-kpis ln-kpis">${cardsHtml}</section>

    <section class="card card-gap" id="inPolicies">
      <div class="graphtitle"><b>Your policies</b></div>
      <div class="small">Riders are shown under their policy. Premiums paid = Expense rows with the policy's keyword; time left = share of the cover term still to run.</div>
      <div class="mk-tablewrap"><table class="mk-table ln-table in-table">
        <thead><tr><th>Policy</th><th>Type</th><th>Insurer</th><th class="num">Sum assured</th><th class="num">Premium</th><th>Premiums paid</th><th>Time left</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </section>

    <div class="ln-cards card-gap" id="inCards">${s.policies.map((x) => policyCard(x, today)).join("")}</div>

    ${cmp}

    <section class="card card-gap" id="inPremiums">
      <div class="graphtitle"><b>Premiums next 12 months</b></div>
      <div class="small">From each policy's start date and frequency, at the current premium. Hover a bar for the detail.</div>
      ${premiumBars(s)}
      <div class="legend">${legend}</div>
    </section>

    <section class="card card-gap" id="inInsights">
      <div class="graphtitle"><b>Insights</b></div>
      <div class="ln-insights">${insightsHtml(s, lifeCover)}</div>
    </section>`;
}

/* ------------ Page switching ------------ */

export function updateInsuranceCount(): void {
  const el = document.querySelector("[data-count='insurance']");
  if (el) el.textContent = insuranceData?.policies.length ? String(insuranceData.policies.length) : "";
}

function setupInsuranceCurrency(): void {
  const code = CONFIG.currency;
  $("currency").innerHTML = `<label class="cur-opt" title="${esc(code)}"><input type="radio" name="currency" value="${esc(code)}" checked aria-label="${esc(code)}"><span aria-hidden="true">${esc(currencySymbol(code))}</span></label>`;
  $("currency").hidden = true;
  if (activeCurrency !== code) setActiveCurrency(code);
  setMoneyCurrency(code);
}

export function selectInsurance(): void {
  showPage("insurance");
  setupInsuranceCurrency();
  renderInsurance();
}

export function setupInsurance(): void {
  document.querySelectorAll<HTMLElement>(".side-item[data-page='insurance']").forEach((b) => {
    b.onclick = () => {
      if (activePage === "insurance") return;
      selectInsurance();
      window.scrollTo({ top: 0 });
    };
  });
}
