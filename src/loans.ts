import { CONFIG } from "./config";
import { excelDate, parseAmount } from "./cellValues";
import { monthIndex, monthName } from "./insights";
import { mkDate, mkFindHeader } from "./market";
import { moduleData } from "./modules";
import { activePage, shortMonth, showPage } from "./overview";
import { currencySymbol } from "./settings";
import { activeCurrency, setActiveCurrency } from "./state";
import type { AccountEntry, SheetMatrix, Transaction } from "./types";
import { $, emptyCardHtml, esc, money, moneyShort, roundCents, setMoneyCurrency, todayIso } from "./utils";

/* =========================================================================
loans.ts
The Loans page (#loansPage): what is left to pay on each loan, when it ends,
and what a property adds to net worth.

Reads two tables of the finance workbook, found by their HEADINGS:
  - "Loans": Loan | Keyword | Type | EMI, optional Asset, Expense category,
    Principal, Rate %, Tenure (months). One row per loan, in the order the
    loans are paid. All figures are YOUR part only.
  - "Property": Asset | Price, optional Expense category, Stamp duty &
    registration, Other costs, My share %, Down payment, Bought on.

Payments are rows of the Expense sheet: a row belongs to a loan when its
Particulars contain the loan's Keyword as a whole word (any letter case),
and, when the loan names an Expense category, the row is in that category.
Rows of those categories without any keyword are not counted and are
listed under Insights.

Two kinds of loan:
  - Bank (Type "Bank"): replayed month by month from Principal, Rate % and
    the payments. Starts at the first payment; closed when a payment leaves
    less than half an EMI (a closing payment is taken as it is: banks charge
    interest by the day). Saving = EMI × Tenure − what was paid.
  - Any other type is a fixed total, no interest at all: owed = EMI ×
    Tenure, left = owed − paid. Its monthly payments start when the loan
    above it (same Asset) was due to end; lump sums only bring the end
    earlier.
========================================================================= */

/* ------------ Reading the sheets ------------ */

export interface LoanRow {
  asset: string;
  loan: string;
  keyword: string;
  category: string;
  bank: boolean;
  type: string;
  principal: number | null;
  rate: number | null;
  tenure: number | null;
  emi: number;
}

export interface PropertyRow {
  asset: string;
  category: string;
  price: number;
  stampDuty: number;
  otherCosts: number;
  /** 0..1 */
  share: number;
  downPayment: number | null;
  /** "YYYY-MM-DD" */
  boughtOn: string | null;
}

export interface LoansData {
  loans: LoanRow[];
  properties: PropertyRow[];
  sheetNames: string[];
  skipped: number;
}

let loansData: LoansData | null = null;
export function setLoansData(value: LoansData | null): void {
  loansData = value;
}
export function loansSheetNames(): string[] {
  return hasLoansData() ? loansData!.sheetNames : [];
}
export function hasLoansData(): boolean {
  return !!loansData && (loansData.loans.length > 0 || loansData.properties.length > 0);
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = parseAmount(typeof v === "string" ? v.replace(/%\s*$/, "") : v);
  return n !== null && Number.isFinite(n) ? n : null;
};

/** 9.4, "9.4%" or 0.094 (a cell formatted as %) -> 9.4 */
const percent = (v: unknown): number | null => {
  const n = num(v);
  if (n === null) return null;
  return n > 0 && n < 1 ? n * 100 : n;
};

export function parseLoans(sheets: SheetMatrix[]): LoansData | null {
  const loans: LoanRow[] = [];
  const properties: PropertyRow[] = [];
  const sheetNames: string[] = [];
  let skipped = 0;
  for (const { name, grid } of sheets) {
    const lh = mkFindHeader(grid, ["loan", "keyword", "emi"]);
    const ph = lh ? null : mkFindHeader(grid, ["asset", "price"]);
    const h = lh || ph;
    if (!h) continue;
    sheetNames.push(name);
    const c = h.cols;
    const col = (...keys: string[]) => keys.map((k) => c[k]).find((x) => x !== undefined);
    const cell = (row: (string | number)[], ...keys: string[]) => {
      const i = col(...keys);
      return i === undefined ? undefined : row[i];
    };
    const txt = (row: (string | number)[], ...keys: string[]) => String(cell(row, ...keys) ?? "").trim();
    for (let r = h.row + 1; r < grid.length; r++) {
      const row = grid[r];
      if (!row || row.every((v) => String(v ?? "").trim() === "")) continue;
      if (lh) {
        const loan = txt(row, "loan");
        const keyword = txt(row, "keyword");
        const emi = num(cell(row, "emi"));
        if (!loan || !keyword || !emi || emi <= 0) {
          skipped++;
          continue;
        }
        const type = txt(row, "type");
        const tenure = num(cell(row, "tenuremonths", "tenure", "months"));
        loans.push({
          asset: txt(row, "asset"),
          loan,
          keyword,
          category: txt(row, "expensecategory", "category"),
          bank: /bank/i.test(type),
          type: type || "Custom",
          principal: num(cell(row, "principal")),
          rate: percent(cell(row, "rate%", "rate", "interest%", "interestrate")),
          tenure: tenure && tenure > 0 ? Math.round(tenure) : null,
          emi,
        });
      } else {
        const asset = txt(row, "asset");
        const price = num(cell(row, "price"));
        if (!asset || price === null || price <= 0) {
          skipped++;
          continue;
        }
        const share = percent(cell(row, "myshare%", "myshare", "share%", "share"));
        const d = excelDate(cell(row, "boughton", "purchasedate", "date"));
        properties.push({
          asset,
          category: txt(row, "expensecategory", "category"),
          price,
          stampDuty: num(cell(row, "stampduty&registration", "stampduty", "stampdutyregistration")) ?? 0,
          otherCosts: num(cell(row, "othercosts", "other")) ?? 0,
          share: share === null ? 1 : Math.max(0, Math.min(100, share)) / 100,
          downPayment: num(cell(row, "downpayment")),
          boughtOn: d ? d.toISOString().slice(0, 10) : null,
        });
      }
    }
  }
  if (!sheetNames.length) return null;
  return { loans, properties, sheetNames, skipped };
}

/* ------------ Working out each loan ------------ */

export interface LoanPayment {
  date: string;
  particular: string;
  amount: number;
}

export interface LoanResult {
  row: LoanRow;
  color: string;
  payments: LoanPayment[];
  /** Paid per month index */
  byMonth: Map<number, number>;
  paid: number;
  /** Month of the first payment (bank) or the first monthly payment (fixed) */
  start: number | null;
  /** End on the original plan: start + tenure − 1 */
  plannedEnd: number | null;
  /** Expected last month now (open loans) */
  end: number | null;
  /** Month the loan was cleared */
  closed: number | null;
  /** What it takes to clear the loan today */
  toClear: number;
  /** What is still to be paid on the plan (bank: EMI × months left; fixed: left) */
  left: number;
  /** Bank: EMI × Tenure. Fixed: EMI × Tenure */
  total: number;
  /** Bank, closed: total − paid */
  saved: number | null;
  /** Bank: closing payment */
  closingPayment: number | null;
  /** Bank, closed: paid above (+) or below (−) the app's estimate of the
   * closing amount: charges, or interest the bank charged by the day */
  closingDiff: number | null;
  /** Fixed: payments made before monthly payments start, or above 1.5 EMI */
  lumpSums: LoanPayment[];
  /** Months after the start (current month excluded) without a payment */
  missed: number[];
  /** Debt to clear at the end of each month, from the loan's first month */
  debtByMonth: Map<number, number>;
  /** Bank loan without Principal / Rate % / Tenure: counted as a fixed total */
  incomplete: boolean;
  /** Next payment: month and amount */
  next: { m: number; amount: number } | null;
}

export interface LoansSummary {
  loans: LoanResult[];
  /** Rows of the loan categories without a keyword (not counted) */
  untagged: LoanPayment[];
  /** Rows whose Particulars hold keywords of two loans (first loan wins) */
  twoKeywords: LoanPayment[];
  properties: PropertyRow[];
  nowM: number;
}

const COLORS = ["#be123c", "#f97316", "#7c3aed", "#0f766e", "#2563eb", "#ca8a04", "#db2777", "#475569"];

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whole word, any letter case: "PL" matches "PL EMI", not "PLOT". */
export const keywordRe = (kw: string): RegExp => new RegExp(`(^|[^\\p{L}\\p{N}])${escRe(kw.trim())}($|[^\\p{L}\\p{N}])`, "iu");

/** "YYYY-MM-DD" plus n months (the day is kept, or the month's last day). */
function addMonthsIso(iso: string, n: number): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1 + n;
  const d = Number(iso.slice(8, 10));
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, lastDay))).toISOString().slice(0, 10);
}
const daysBetween = (a: string, b: string) => Math.max(0, (Date.parse(b) - Date.parse(a)) / 86400000);
const monthEnd = (m: number) => new Date(Date.UTC(Math.floor(m / 12), (m % 12) + 1, 0)).toISOString().slice(0, 10);

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** First month a loan's debt exists: the property's purchase, else its first month. */
function debtFrom(row: LoanRow, properties: PropertyRow[], first: number | null): number | null {
  const p = properties.find((x) => row.asset && same(x.asset, row.asset));
  const bought = p?.boughtOn ? monthIndex(p.boughtOn) : null;
  if (bought !== null && first !== null) return Math.min(bought, first);
  return bought ?? first;
}

export function computeLoans(data: Pick<LoansData, "loans" | "properties">, expense: Transaction[], today: string): LoansSummary {
  const nowM = monthIndex(today);
  const res = data.loans.map((row, i) => ({ row, re: keywordRe(row.keyword), color: COLORS[i % COLORS.length]!, payments: [] as LoanPayment[] }));
  const cats = new Set([...data.loans.map((l) => l.category), ...data.properties.map((p) => p.category)].filter(Boolean).map((c) => c.toLowerCase()));
  const untagged: LoanPayment[] = [];
  const twoKeywords: LoanPayment[] = [];
  const sorted = [...expense].sort((a, b) => (a.Date < b.Date ? -1 : a.Date > b.Date ? 1 : 0));
  for (const t of sorted) {
    if (t.Date > today) continue;
    const p: LoanPayment = { date: t.Date, particular: t.Particular, amount: t.Amount };
    const hits = res.filter((l) => (!l.row.category || same(l.row.category, t.Category)) && l.re.test(t.Particular));
    if (hits.length) {
      hits[0]!.payments.push(p);
      if (hits.length > 1) twoKeywords.push(p);
    } else if (cats.has(t.Category.trim().toLowerCase())) untagged.push(p);
  }

  const out: LoanResult[] = [];
  // Month the loan above (same Asset) was due to end, for fixed loans
  const dueEnd = new Map<string, number>();
  for (const l of res) {
    const row = l.row;
    const byMonth = new Map<number, number>();
    for (const p of l.payments) {
      const m = monthIndex(p.date);
      byMonth.set(m, roundCents((byMonth.get(m) || 0) + p.amount));
    }
    const paid = roundCents(l.payments.reduce((s, p) => s + p.amount, 0));
    const months = [...byMonth.keys()].sort((a, b) => a - b);
    const firstPay = months.length ? months[0]! : null;
    const lastPay = months.length ? months[months.length - 1]! : null;
    const assetKey = row.asset.toLowerCase();
    const emi = row.emi;
    const canReplay = row.bank && row.principal !== null && row.principal > 0 && row.rate !== null && row.tenure !== null;
    const debtByMonth = new Map<number, number>();
    const missed: number[] = [];
    const base = {
      row,
      color: l.color,
      payments: l.payments,
      byMonth,
      paid,
      incomplete: row.bank && !canReplay,
      missed,
      debtByMonth,
    };

    if (canReplay) {
      const P = row.principal!;
      const r = row.rate! / 1200;
      const tenure = row.tenure!;
      const total = roundCents(emi * tenure);
      const start = firstPay;
      let closed: number | null = null;
      let closingDiff: number | null = null;
      let b = P;
      const from = debtFrom(row, data.properties, start);
      if (from !== null) for (let m = from; m < (start ?? nowM + 1) && m <= nowM; m++) debtByMonth.set(m, P);
      // Like the bank: an EMI-sized payment pays a month's interest (Rate ÷ 12) per
      // month since the last EMI; a larger payment (part payment, closing) pays
      // interest by the day since the last payment. Closed once what is left
      // is within the tolerance (rounding, or interest charged by the day).
      const pays = l.payments;
      const dayRate = row.rate! / 36500;
      const tol = Math.max(1000, P * 0.005);
      let last = pays.length ? addMonthsIso(pays[0]!.date, -1) : "";
      let lastWasEmi = true;
      const accrued = (iso: string) => (last && iso > last ? b * dayRate * daysBetween(last, iso) : 0);
      if (start !== null) {
        const stop = Math.max(lastPay!, nowM);
        let i = 0;
        for (let m = start; m <= stop && closed === null; m++) {
          while (i < pays.length && monthIndex(pays[i]!.date) === m) {
            const p = pays[i++]!;
            const emiSized = p.amount <= emi * 1.5;
            if (emiSized && lastWasEmi) b *= Math.pow(1 + r, Math.max(1, m - monthIndex(last)));
            else b += accrued(p.date);
            b -= p.amount;
            last = p.date;
            lastWasEmi = emiSized;
            if (b <= tol) {
              closed = m;
              // Later rows of the loan (a fee paid separately) count as charges
              const later = pays.slice(i).reduce((a, x) => a + x.amount, 0);
              closingDiff = roundCents(later - b);
              break;
            }
          }
          if (closed !== null) {
            debtByMonth.set(m, 0);
            break;
          }
          if (!byMonth.has(m) && m < nowM) missed.push(m);
          if (m <= nowM) debtByMonth.set(m, Math.max(0, roundCents(b + accrued(m === nowM ? today : monthEnd(m)))));
        }
      }
      const plannedEnd = start === null ? null : start + tenure - 1;
      const toClear = closed !== null ? 0 : Math.max(0, roundCents(b + accrued(today)));
      // Months still to pay at this EMI
      let monthsLeft = 0;
      if (toClear > 0) {
        monthsLeft = r === 0 ? Math.ceil(toClear / emi) : b * r >= emi ? Infinity : Math.ceil(-Math.log(1 - (toClear * r) / emi) / Math.log(1 + r));
      }
      const nextM = byMonth.has(nowM) ? nowM + 1 : nowM;
      const end = closed !== null ? closed : start === null ? null : Number.isFinite(monthsLeft) ? nextM + monthsLeft - 1 : null;
      if (plannedEnd !== null) dueEnd.set(assetKey, plannedEnd);
      out.push({
        ...base,
        start,
        plannedEnd,
        end,
        closed,
        toClear,
        left: closed !== null ? 0 : start === null ? total : Number.isFinite(monthsLeft) ? roundCents(emi * monthsLeft) : toClear,
        total,
        saved: closed !== null ? roundCents(total - paid) : null,
        closingPayment: closed !== null ? byMonth.get(closed) || 0 : null,
        closingDiff,
        lumpSums: [],
        next: closed !== null ? null : { m: start === null ? nowM : nextM, amount: emi },
      });
      continue;
    }

    // Fixed total: no interest at all
    const tenure = row.tenure ?? (row.bank && row.principal ? Math.ceil(row.principal / emi) : null);
    const total = roundCents(emi * (tenure ?? 0));
    const left = Math.max(0, roundCents(total - paid));
    const above = dueEnd.get(assetKey);
    const start = above !== undefined ? above + 1 : firstPay;
    const plannedEnd = start !== null && tenure ? start + tenure - 1 : null;
    if (plannedEnd !== null) dueEnd.set(assetKey, plannedEnd);
    let closed: number | null = null;
    let end: number | null = null;
    let next: LoanResult["next"] = null;
    if (total > 0 && left <= 0) closed = lastPay;
    else if (start !== null && total > 0) {
      const from = start > nowM ? start : byMonth.has(nowM) ? nowM + 1 : nowM;
      end = from + Math.ceil(left / emi) - 1;
      next = { m: from, amount: Math.min(emi, left) };
    }
    if (start !== null) for (let m = start; m < nowM && (closed === null || m < closed); m++) if (!byMonth.has(m)) missed.push(m);
    const lumpSums = l.payments.filter((p) => start === null || monthIndex(p.date) < start || p.amount > emi * 1.5);
    // Debt by month: what is left of the fixed total
    const from = debtFrom(row, data.properties, firstPay !== null && start !== null ? Math.min(firstPay, start) : (firstPay ?? start));
    if (from !== null && total > 0) {
      let cum = 0;
      for (let m = from; m <= nowM; m++) {
        cum += byMonth.get(m) || 0;
        debtByMonth.set(m, Math.max(0, roundCents(total - cum)));
        if (closed !== null && m >= closed) break;
      }
    }
    out.push({
      ...base,
      start,
      plannedEnd,
      end: closed ?? end,
      closed,
      toClear: left,
      left,
      total,
      saved: null,
      closingPayment: null,
      closingDiff: null,
      lumpSums,
      next,
    });
  }
  return { loans: out, untagged, twoKeywords, properties: data.properties, nowM };
}

/** Loans of a property (same Asset). */
const loansOf = (s: LoansSummary, p: PropertyRow) => s.loans.filter((l) => same(l.row.asset, p.asset));

/** Property value (Price × My share) and loan debts as net worth entries, one per month end. */
export function loanNetWorthEntries(s: LoansSummary, currency: string): AccountEntry[] {
  const out: AccountEntry[] = [];
  const end = (m: number) => new Date(Date.UTC(Math.floor(m / 12), (m % 12) + 1, 0)).toISOString().slice(0, 10);
  const iso = (m: number) => (m >= s.nowM ? todayIso() : end(m));
  for (const p of s.properties) {
    const from = p.boughtOn ? monthIndex(p.boughtOn) : Math.min(s.nowM, ...loansOf(s, p).flatMap((l) => [...l.debtByMonth.keys()]));
    if (from > s.nowM) continue;
    // One entry is enough: the value stays the price until the property is sold
    out.push({ date: p.boughtOn && from < s.nowM ? p.boughtOn : iso(from), account: p.asset, type: "Property", kind: "asset", balance: roundCents(p.price * p.share), currency });
  }
  for (const l of s.loans) {
    const months = [...l.debtByMonth.keys()].sort((a, b) => a - b);
    let last: number | null = null;
    for (const m of months) {
      const v = l.debtByMonth.get(m)!;
      if (v === last) continue;
      out.push({ date: iso(m), account: l.row.asset ? `${l.row.loan} (${l.row.asset})` : l.row.loan, type: "Loan", kind: "debt", balance: v, currency });
      last = v;
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Everything the page shows; null without a Loans / Property sheet. */
export function loansSummary(): LoansSummary | null {
  if (!hasLoansData()) return null;
  return computeLoans(loansData!, moduleData.expense?.records || [], todayIso());
}

/** For the Net worth page (in the workbook's main currency only). */
export function loanEntriesFor(currency: string): AccountEntry[] {
  if (currency !== CONFIG.currency) return [];
  const s = loansSummary();
  return s ? loanNetWorthEntries(s, currency) : [];
}

/* ------------ Drawing ------------ */

const POS = "ov-pos";
const NEG = "ov-neg";
const DEBT = "#be123c";
const L = (v: number) => moneyShort(v);
/** "+₹19.5L" / "−₹2L" */
const signedL = (v: number) => `${v < 0 ? "−" : v > 0 ? "+" : ""}${moneyShort(Math.abs(v))}`;
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : "–");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const monthsList = (ms: number[]) => ms.map(monthName).join(", ");

function line(name: string, note: string, value: string, cls = "", strong = false): string {
  return `<div class="nw-line${strong ? " nw-total" : ""}"><span>${esc(name)}</span><span class="small">${esc(note)}</span><b class="${cls}">${esc(value)}</b></div>`;
}

function progress(paid: number, total: number, color: string): string {
  const w = total > 0 ? Math.max(0, Math.min(100, (paid / total) * 100)).toFixed(1) : "0";
  return `<span class="nw-track"><span style="width:${w}%;background:${color}"></span></span>`;
}

function statusText(l: LoanResult, nowM: number): string {
  if (l.closed !== null) {
    const early = l.plannedEnd !== null ? l.plannedEnd - l.closed : 0;
    return `Closed ${monthName(l.closed)}${early > 0 ? `, ${plural(early, "month")} early` : ""}`;
  }
  if (l.start === null) return l.payments.length ? "Waiting to start" : "No payments yet";
  if (l.start > nowM) return `Monthly from ${monthName(l.start)}${l.end !== null ? ` · ends ${monthName(l.end)}` : ""}`;
  return l.end !== null ? `Paying · ends ${monthName(l.end)}` : "Paying";
}

function loanCard(l: LoanResult): string {
  const row = l.row;
  const head = (tag: string, text: string) => `<div class="ln-head"><span class="ov-sw" style="background:${l.color}"></span><b>${esc(row.loan)}</b>${row.asset ? `<span class="small"> · ${esc(row.asset)}</span>` : ""}<span class="ln-tag">${esc(tag)}</span></div><div class="small">${esc(text)}</div>`;
  if (row.bank && !l.incomplete) {
    const emiMonths = [...l.byMonth.keys()].filter((m) => m !== l.closed).length;
    const lines =
      l.closed !== null
        ? [
            line("Schedule", `${money(row.emi)} × ${row.tenure} months`, L(l.total)),
            line("Monthly EMIs paid", plural(emiMonths, "month"), L(l.paid - (l.closingPayment || 0))),
            line("Closing payment", monthName(l.closed), L(l.closingPayment || 0)),
            l.closingDiff !== null && Math.abs(l.closingDiff) >= 1
              ? line(
                  "Closing difference",
                  l.closingDiff > 0 ? "charges or rounding" : "bank charged by the day",
                  `${l.closingDiff > 0 ? "+" : "−"}${money(Math.abs(l.closingDiff))}`,
                )
              : "",
            line("Actually paid", "", L(l.paid)),
            line("You saved", "schedule − actually paid", L(l.saved || 0), (l.saved || 0) >= 0 ? POS : NEG, true),
          ]
        : [
            line("Schedule", `${money(row.emi)} × ${row.tenure} months`, L(l.total)),
            line("Paid so far", plural(l.byMonth.size, "month"), L(l.paid)),
            line("To clear today", "principal still owed", L(l.toClear), NEG),
            line("Left on the schedule", l.end !== null ? `EMIs until ${monthName(l.end)}` : "", L(l.left)),
            line("Planned end", l.plannedEnd !== null ? monthName(l.plannedEnd) : "–", l.end !== null && l.plannedEnd !== null && l.end < l.plannedEnd ? `${plural(l.plannedEnd - l.end, "month")} early` : "on plan", "", true),
          ];
    const sub = l.closed !== null ? `closed ${monthName(l.closed)}` : `${row.rate}% · ${row.tenure} months`;
    return `<section class="card ln-card">${head(`Bank · ${sub}`, "Replayed month by month with your payments, from Principal and Rate %.")}
      <div class="nw-bridge">${lines.join("")}</div></section>`;
  }
  const tag = l.start !== null ? `fixed total · monthly from ${monthName(l.start)}` : "fixed total";
  const lumps = l.lumpSums.reduce((a, p) => a + p.amount, 0);
  const lines = [
    line("Total", row.tenure ? `${money(row.emi)} × ${row.tenure} months` : "", L(l.total)),
    lumps ? line("Lump sums", [...new Set(l.lumpSums.map((p) => monthName(monthIndex(p.date))))].join(", "), L(lumps), POS) : "",
    line("Paid", plural(l.payments.length, "payment"), L(l.paid)),
    line("Left to pay", "", L(l.left), l.left > 0 ? NEG : POS, true),
  ];
  const tail =
    l.closed !== null
      ? [line("Paid off", monthName(l.closed), "✓", POS)]
      : [
          line("Months to go", `at ${money(row.emi)} a month`, String(Math.ceil(l.left / row.emi))),
          line("Finishes", l.plannedEnd !== null ? `planned ${monthName(l.plannedEnd)}` : "", l.end !== null ? monthName(l.end) : "–", l.end !== null && l.plannedEnd !== null && l.end < l.plannedEnd ? POS : ""),
        ];
  const note = l.incomplete ? "Type is Bank but Principal, Rate % or Tenure is missing, so it is counted as a plain total." : "A plain total, no interest. Lump sums only move the finish date earlier.";
  return `<section class="card ln-card">${head(tag, note)}
    <div class="ln-progress small">Paid ${esc(L(l.paid))} of ${esc(L(l.total))} · ${esc(pct(l.paid, l.total))}</div>${progress(l.paid, l.total, l.color)}
    <div class="nw-bridge">${lines.join("")}${tail.join("")}</div></section>`;
}

function propertyCard(p: PropertyRow, s: LoansSummary): string {
  const mine = roundCents(p.price * p.share);
  const debt = roundCents(loansOf(s, p).reduce((a, l) => a + l.toClear, 0));
  const net = mine - debt;
  const cost = p.price + p.stampDuty + p.otherCosts;
  const sharePct = `${Math.round(p.share * 1000) / 10}%`;
  return `<section class="card ln-card"><div class="ln-head"><b>${esc(p.asset)}</b><span class="ln-tag">${esc(p.boughtOn ? `bought ${mkDate(p.boughtOn)}` : "property")}</span></div>
    <div class="small">Value stays at the price until it is sold.</div>
    <div class="nw-bridge">
      ${line("Price", "", L(p.price))}
      ${p.stampDuty ? line("Stamp duty & registration", "", L(p.stampDuty)) : ""}
      ${p.otherCosts ? line("Other costs", "", L(p.otherCosts)) : ""}
      ${p.stampDuty || p.otherCosts ? line("Cost", "price + costs", L(cost)) : ""}
      ${p.downPayment !== null ? line("Down payment", "yours", L(p.downPayment)) : ""}
      ${line("Your share", `${sharePct} of the price`, L(mine))}
      ${line("Loans to clear today", plural(loansOf(s, p).filter((l) => l.toClear > 0).length, "loan"), debt ? `−${L(debt)}` : L(0), debt ? NEG : "")}
      ${line("In net worth", "your share − loans", signedL(net), net < 0 ? NEG : POS, true)}
    </div></section>`;
}

// Stacked bars per month, built like the Expense / Market bars (.bars, .col-track, axis)
function barsHtml(s: LoansSummary): string {
  const all = s.loans.flatMap((l) => [...l.byMonth.keys()]);
  if (!all.length) return '<div class="small nodata">No loan payments in the Expense sheet yet.</div>';
  const first = Math.min(...all);
  const last = Math.max(...all, s.nowM);
  const months: number[] = [];
  for (let m = first; m <= last; m++) months.push(m);
  const totals = months.map((m) => s.loans.reduce((a, l) => a + (l.byMonth.get(m) || 0), 0));
  const maxEmi = Math.max(...s.loans.map((l) => l.row.emi));
  const cap = maxEmi * 4;
  const top = Math.max(1, Math.min(cap, Math.max(...totals)));
  const axis = [1, 0.75, 0.5, 0.25, 0].map((p) => `<span class="axis-val" style="top:${(1 - p) * 100}%">${p ? esc(moneyShort(top * p)) : "0"}</span>`).join("");
  const emiPct = Math.min(100, (maxEmi / top) * 100).toFixed(1);
  const cols = months
    .map((m, i) => {
      const total = totals[i]!;
      const cut = total > top;
      const parts = s.loans.filter((l) => l.byMonth.get(m));
      const scale = cut ? top / total : 1;
      const segs = parts.map((l) => `<span class="ln-seg" style="height:${(((l.byMonth.get(m) || 0) * scale) / top) * 100}%;background:${l.color}"></span>`).join("");
      const tip = esc(`${monthName(m)}\n${parts.length ? parts.map((l) => `${l.row.loan}: ${money(l.byMonth.get(m))}`).join("\n") : "No loan payment"}${parts.length > 1 ? `\nTotal ${money(total)}` : ""}`);
      return `<button type="button" title="${tip}" aria-label="${tip}"><span class="col-track ln-track"><span class="ln-emi" style="bottom:${emiPct}%"></span><span class="ln-stack${cut ? " ln-cut" : ""}">${cut ? `<span class="ln-cutval">${esc(moneyShort(total))}</span>` : ""}${segs}</span></span><span class="col-name"><span class="col-label">${esc(shortMonth(m))}</span></span></button>`;
    })
    .join("");
  const axisW = Math.max(34, Math.max(...[1, 0.75, 0.5, 0.25].map((p) => moneyShort(top * p).length)) * 6 + 12);
  return `<div class="bars ln-bars" style="--lncols:${Math.min(18, Math.max(months.length, 6))};--axis:${axisW}px"><div class="axis-col yaxis"><div class="axis-plot">${axis}</div></div>${cols}<div class="axis-col filler"><div class="axis-plot"></div></div></div>`;
}

function insightsHtml(s: LoansSummary): string {
  const items: string[] = [];
  const add = (head: string, big: string, text: string, cls = "") =>
    items.push(`<div class="ln-insight"><span class="small">${esc(head)}</span><b class="${cls}">${esc(big)}</b><span class="small">${esc(text)}</span></div>`);
  for (const l of s.loans) {
    if (l.saved !== null && l.closed !== null) {
      const early = l.plannedEnd !== null ? l.plannedEnd - l.closed : 0;
      add(l.row.loan, L(l.saved), `saved by closing ${early > 0 ? `${plural(early, "month")} early` : "it"} (${monthName(l.closed)}).`, POS);
    }
    const lumps = l.lumpSums.reduce((a, p) => a + p.amount, 0);
    if (!l.row.bank && lumps && l.plannedEnd !== null && l.end !== null && l.end < l.plannedEnd) {
      add(l.row.loan, `${plural(l.plannedEnd - l.end, "month")} sooner`, `Lump sums of ${L(lumps)} move the end from ${monthName(l.plannedEnd)} to ${monthName(l.end)}.`, POS);
    }
    if (l.missed.length && l.closed === null) {
      add(l.row.loan, plural(l.missed.length, "month"), `without a payment since monthly payments started: ${monthsList(l.missed.slice(-6))}${l.missed.length > 6 ? " …" : ""}.`, NEG);
    }
    if (!l.payments.length) add(l.row.loan, "No payments found", `No Expense row has "${l.row.keyword}" in its Particulars${l.row.category ? ` in ${l.row.category}` : ""}.`);
    if (l.incomplete) add(l.row.loan, "Counted as a plain total", "Type is Bank but Principal, Rate % or Tenure is empty.");
  }
  if (s.untagged.length) {
    const sum = s.untagged.reduce((a, p) => a + p.amount, 0);
    const list = s.untagged
      .slice(-5)
      .map((p) => `<li><span>${esc(mkDate(p.date))} · ${esc(p.particular || "(no particulars)")}</span><b>${esc(money(p.amount))}</b></li>`)
      .join("");
    items.push(
      `<div class="ln-insight"><span class="small">Not a loan payment</span><b>${esc(plural(s.untagged.length, "row"))} · ${esc(L(sum))}</b><span class="small">in the loan categories without a loan keyword, so not counted${s.untagged.length > 5 ? ". Latest 5:" : ":"}</span><ul class="ln-list">${list}</ul></div>`,
    );
  }
  if (s.twoKeywords.length) {
    add("Two keywords", plural(s.twoKeywords.length, "row"), `name two loans, e.g. "${s.twoKeywords[0]!.particular}". Each went to the loan higher in the Loans sheet.`);
  }
  return items.length ? items.join("") : '<div class="small">Nothing to point out.</div>';
}

export function renderLoans(): void {
  if (activePage !== "loans") return;
  const body = $("lnBody");
  const s = loansSummary();
  if (!s) {
    $("lnSub").textContent = "What is left on each loan, and when it ends";
    body.innerHTML = emptyCardHtml(
      "Loans",
      "Add a Loans sheet",
      'Add a sheet named "Loans" with the headings Asset, Loan, Keyword, Expense category, Type, Principal, Rate %, Tenure (months) and EMI, one row per loan in the order you pay them (your part only). Type Bank is replayed with interest; any other type is a plain total (EMI × Tenure). Put the loan\'s Keyword in the Particulars of every Expense row that pays it. An optional "Property" sheet (Asset, Expense category, Price, Stamp duty & registration, Other costs, My share %, Down payment, Bought on) adds the property to Net worth.',
    );
    return;
  }
  const nowM = s.nowM;
  $("lnSub").textContent = `"${loansData!.sheetNames.join('", "')}" sheet${loansData!.sheetNames.length > 1 ? "s" : ""} + Expense rows with each loan's keyword · your part only${loansData!.skipped ? ` · ${loansData!.skipped} rows skipped (Loan, Keyword or EMI missing)` : ""}`;

  const open = s.loans.filter((l) => l.closed === null);
  const left = roundCents(open.reduce((a, l) => a + l.left, 0));
  const toClear = roundCents(open.reduce((a, l) => a + l.toClear, 0));
  const nexts = open.filter((l) => l.next).sort((a, b) => a.next!.m - b.next!.m);
  const ends = open.map((l) => l.end).filter((m): m is number => m !== null);
  const planned = open.map((l) => l.plannedEnd).filter((m): m is number => m !== null);
  const freeM = ends.length === open.length && ends.length ? Math.max(...ends) : null;
  const planM = planned.length ? Math.max(...planned) : null;
  const closedBank = s.loans.filter((l) => l.saved !== null);
  const saved = closedBank.reduce((a, l) => a + (l.saved || 0), 0);
  const propNet = s.properties.reduce((a, p) => a + p.price * p.share - loansOf(s, p).reduce((b, l) => b + l.toClear, 0), 0);

  const cards: { label: string; dot: string; value: string; sub: string; cls: string }[] = [
    { label: "Left to pay", dot: DEBT, value: L(left), sub: toClear !== left ? `${L(toClear)} would clear it today` : `${plural(open.length, "loan")} open, your part`, cls: "" },
    nexts.length
      ? { label: "Next monthly payment", dot: "#f97316", value: monthName(nexts[0]!.next!.m), sub: `${money(nexts[0]!.next!.amount)} to ${nexts[0]!.row.loan}`, cls: "" }
      : { label: "Next monthly payment", dot: "#f97316", value: "–", sub: open.length ? "No start month yet" : "Nothing left to pay", cls: "" },
    {
      label: "Debt-free",
      dot: "#0f766e",
      value: !open.length ? "Now" : freeM !== null ? monthName(freeM) : "–",
      sub: freeM !== null && planM !== null && planM > freeM ? `${plural(planM - freeM, "month")} before ${monthName(planM)}` : freeM !== null ? "on the plan" : open.length ? "Some loans have no start yet" : "All loans cleared",
      cls: POS,
    },
  ];
  if (closedBank.length) cards.push({ label: "Saved on bank loans", dot: "#0f766e", value: L(saved), sub: "schedule − what you paid", cls: saved >= 0 ? POS : NEG });
  if (s.properties.length) {
    const p = s.properties[0]!;
    cards.push({
      label: s.properties.length === 1 ? `${p.asset} in net worth` : "Property in net worth",
      dot: "#0f766e",
      value: signedL(roundCents(propNet)),
      sub: s.properties.length === 1 ? `${Math.round(p.share * 1000) / 10}% of ${L(p.price)} − loans to clear` : "your shares − loans to clear",
      cls: propNet < 0 ? NEG : POS,
    });
  }
  const cardsHtml = cards
    .map((c) => `<div class="card ov-kpi"><span class="small ov-kpi-label"><span class="ov-dot" style="background:${c.dot}"></span>${esc(c.label)}</span><b class="${c.cls}">${esc(c.value)}</b><span class="small">${esc(c.sub)}</span></div>`)
    .join("");

  const showAsset = s.loans.some((l) => l.row.asset);
  const rows = s.loans
    .map(
      (l) => `<tr><td><span class="ov-sw" style="background:${l.color}"></span>${esc(l.row.loan)}</td>${showAsset ? `<td>${esc(l.row.asset)}</td>` : ""}<td>${esc(l.row.bank && !l.incomplete ? "Bank" : `${l.row.type} · fixed`)}</td><td class="num">${esc(money(l.total))}</td><td class="num">${esc(money(l.paid))}</td><td class="num ${l.toClear > 0 ? "nw-debt" : POS}">${esc(money(l.closed !== null ? 0 : l.left))}</td><td class="ln-pcell">${progress(l.closed !== null ? 1 : l.paid, l.closed !== null ? 1 : l.total, l.color)}<span class="small">${esc(l.closed !== null ? "100%" : pct(l.paid, l.total))}</span></td><td>${esc(statusText(l, nowM))}</td></tr>`,
    )
    .join("");
  const totalPaid = s.loans.reduce((a, l) => a + l.paid, 0);

  const legend = [...s.loans.map((l) => [l.row.loan, l.color] as const)]
    .map(([n, c]) => `<span class="legend-btn"><span class="legend-swatch" style="background:${c}"></span>${esc(n)}</span>`)
    .join("");

  body.innerHTML = `
    <section class="mk-kpis ln-kpis">${cardsHtml}</section>

    <section class="card card-gap" id="lnTable">
      <div class="graphtitle"><b>Your loans</b></div>
      <div class="small">In the order you pay them. All figures are your part only.</div>
      <div class="mk-tablewrap"><table class="mk-table ln-table">
        <thead><tr><th>Loan</th>${showAsset ? "<th>Asset</th>" : ""}<th>Type</th><th class="num">Total</th><th class="num">Paid</th><th class="num">Left</th><th>Progress</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td>Total</td>${showAsset ? "<td></td>" : ""}<td></td><td class="num">${esc(money(s.loans.reduce((a, l) => a + l.total, 0)))}</td><td class="num">${esc(money(totalPaid))}</td><td class="num">${esc(money(left))}</td><td></td><td></td></tr></tfoot>
      </table></div>
    </section>

    <div class="ln-cards card-gap" id="lnCards">${s.loans.map((l) => loanCard(l)).join("")}${s.properties.map((p) => propertyCard(p, s)).join("")}</div>

    <section class="card card-gap" id="lnBars">
      <div class="graphtitle"><b>Payments by month</b></div>
      <div class="small">Expense rows with a loan keyword, added up per month and coloured by loan. The dashed line is the EMI; months far above it are cut and show their amount. Hover a bar for the detail.</div>
      ${barsHtml(s)}
      <div class="legend">${legend}<span class="legend-btn"><span class="ln-emikey"></span>EMI</span></div>
    </section>

    <section class="card card-gap" id="lnInsights">
      <div class="graphtitle"><b>Insights</b></div>
      <div class="ln-insights">${insightsHtml(s)}</div>
    </section>`;
  // Newest months are at the right end of the chart: show them first
  const scroller = body.querySelector<HTMLElement>(".ln-bars");
  if (scroller) {
    scroller.scrollLeft = scroller.scrollWidth;
    requestAnimationFrame(() => (scroller.scrollLeft = scroller.scrollWidth));
  }
}

/* ------------ Page switching ------------ */

export function updateLoansCount(): void {
  const el = document.querySelector("[data-count='loans']");
  if (el) el.textContent = loansData?.loans.length ? String(loansData.loans.length) : "";
}

// Loans have no currency column: the page uses the workbook's main currency
function setupLoansCurrency(): void {
  const code = CONFIG.currency;
  $("currency").innerHTML = `<label class="cur-opt" title="${esc(code)}"><input type="radio" name="currency" value="${esc(code)}" checked aria-label="${esc(code)}"><span aria-hidden="true">${esc(currencySymbol(code))}</span></label>`;
  $("currency").hidden = true;
  if (activeCurrency !== code) setActiveCurrency(code);
  setMoneyCurrency(code);
}

export function selectLoans(): void {
  showPage("loans");
  setupLoansCurrency();
  renderLoans();
}

export function setupLoans(): void {
  document.querySelectorAll<HTMLElement>(".side-item[data-page='loans']").forEach((b) => {
    b.onclick = () => {
      if (activePage === "loans") return;
      selectLoans();
      window.scrollTo({ top: 0 });
    };
  });
}
