import { dayIndexAtOrBefore, niftyColumn, priceAtOrBefore, priceColumn, type PriceTable } from "./prices";
import type { MarketOrder } from "./types";

/* =========================================================================
portfolio.ts
Everything the daily prices (prices.ts) make possible, worked out from the
orders. Pure functions: no page, no state.

  dailySeries ....... portfolio value, cost, money put in and the same money
                      in NIFTY50, on every trading day
  timeWeighted ...... growth of 1 rupee kept in the portfolio (cash flows
                      taken out), for drawdowns and monthly returns
  drawdownOf ........ largest fall from a peak, when, and the recovery
  monthlyReturns .... return of every calendar month
  exitChecks ........ what each sold holding did after the sale
  buyTimings ........ each buy vs the 50-day average and the 52-week range
  riskOf ............ volatility, beta and correlations (last year)
  watchList ......... holdings far below cost, near a 52-week high or low

Prices are carried forward over days without one. A holding bought before its
first price (or with no price column at all) is valued at its last order price.
========================================================================= */

export interface DailyPoint {
  /** "YYYY-MM-DD" */
  d: string;
  /** Market value of what is held */
  value: number;
  /** Average cost of what is held */
  cost: number;
  /** Money put in so far: buys − sells */
  net: number;
  /** The same buys and sells done in NIFTY50, valued that day (null without the index) */
  nifty: number | null;
  /** NIFTY50 close that day (carried forward) */
  niftyLevel: number | null;
  /** Buys − sells on this day */
  flow: number;
}

export interface DailySeries {
  points: DailyPoint[];
  /** Holdings of the orders with no price column in the files */
  noColumn: string[];
  /** Holdings valued at an order price for some days (bought before their first price) */
  beforeFirstPrice: string[];
  hasNifty: boolean;
}

const sum = (a: number[]): number => a.reduce((s, x) => s + x, 0);

/** Day by day from the first order to the last price day. */
export function dailySeries(orders: MarketOrder[], t: PriceTable): DailySeries | null {
  if (!orders.length || !t.dates.length) return null;
  const first = orders[0]!.date;
  const start = t.dates.findIndex((d) => d >= first);
  if (start < 0) return null;

  const nifty = niftyColumn(t);
  const holdings = [...new Set(orders.map((o) => o.holding))];
  const col = new Map(holdings.map((h) => [h, priceColumn(t, h)]));
  const noColumn = holdings.filter((h) => !col.get(h));
  // No holding has a price column (another person's file, or test data): nothing to show
  if (noColumn.length === holdings.length) return null;
  const early = new Set<string>();

  const qty = new Map<string, number>();
  const cost = new Map<string, number>();
  const last = new Map<string, number>(); // last known price of each holding
  let net = 0;
  let nUnits = 0;
  let lastNifty: number | null = nifty ? priceAtOrBefore(nifty, start) : null;
  // Index level for flows before the index has a price: its first price
  if (nifty && lastNifty === null) {
    const k = nifty.findIndex((v) => !Number.isNaN(v));
    if (k >= 0) lastNifty = nifty[k]!;
  }
  for (const h of holdings) {
    const c = col.get(h);
    const p = c ? priceAtOrBefore(c, start) : null;
    if (p !== null) last.set(h, p);
  }

  const points: DailyPoint[] = [];
  let oi = 0;
  for (let i = start; i < t.dates.length; i++) {
    const d = t.dates[i]!;
    if (nifty && !Number.isNaN(nifty[i]!)) lastNifty = nifty[i]!;
    for (const h of holdings) {
      const c = col.get(h);
      if (c && !Number.isNaN(c[i]!)) last.set(h, c[i]!);
    }
    // Orders up to this day (an order on a holiday counts on the next trading day)
    let flow = 0;
    while (oi < orders.length && orders[oi]!.date <= d) {
      const o = orders[oi++]!;
      const q = qty.get(o.holding) || 0;
      const cst = cost.get(o.holding) || 0;
      if (!last.has(o.holding)) {
        last.set(o.holding, o.price);
        if (col.get(o.holding)) early.add(o.holding);
      }
      if (o.type === "Buy") {
        qty.set(o.holding, q + o.units);
        cost.set(o.holding, cst + o.value);
        net += o.value;
        flow += o.value;
        if (lastNifty) nUnits += o.value / lastNifty;
      } else {
        const u = Math.min(o.units, q);
        cost.set(o.holding, cst - (q ? (cst / q) * u : 0));
        qty.set(o.holding, q - u);
        net -= o.value;
        flow -= o.value;
        if (lastNifty) nUnits -= o.value / lastNifty;
      }
    }
    let value = 0;
    let held = 0;
    for (const [h, q] of qty) {
      if (q <= 1e-9) continue;
      value += q * (last.get(h) ?? 0);
      held += cost.get(h) || 0;
    }
    points.push({ d, value, cost: held, net, nifty: lastNifty ? nUnits * lastNifty : null, niftyLevel: lastNifty, flow });
  }
  return { points, noColumn, beforeFirstPrice: [...early], hasNifty: !!nifty };
}

/**
 * Growth of 1 rupee kept in the portfolio: each day's return is the change in
 * value without that day's buys and sells (time-weighted return).
 */
export function timeWeighted(points: DailyPoint[]): number[] {
  const idx: number[] = [];
  let level = 1;
  for (let i = 0; i < points.length; i++) {
    if (i > 0) {
      const prev = points[i - 1]!.value;
      if (prev > 1) {
        const r = (points[i]!.value - points[i]!.flow) / prev - 1;
        if (Number.isFinite(r) && r > -0.95) level *= 1 + r;
      }
    }
    idx.push(level);
  }
  return idx;
}

export interface Drawdown {
  /** Largest fall from a peak, e.g. -0.18 */
  max: number;
  peak: string;
  trough: string;
  /** First day back at the old peak; null = not yet */
  recovered: string | null;
  /** Calendar days from the trough back to the peak level (or until the last day) */
  recoveryDays: number;
  /** Fall from the highest point so far, on the last day */
  current: number;
  /** Fall from the peak on every day */
  series: number[];
}

const days = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

export function drawdownOf(dates: string[], level: number[]): Drawdown | null {
  if (!level.length) return null;
  let peak = level[0]!;
  let peakAt = 0;
  let worst = 0;
  let worstPeak = 0;
  let worstAt = 0;
  const series: number[] = [];
  level.forEach((v, i) => {
    if (v > peak) {
      peak = v;
      peakAt = i;
    }
    const dd = peak ? v / peak - 1 : 0;
    series.push(dd);
    if (dd < worst) {
      worst = dd;
      worstAt = i;
      worstPeak = peakAt;
    }
  });
  let rec = -1;
  for (let i = worstAt + 1; i < level.length; i++) {
    if (level[i]! >= level[worstPeak]!) {
      rec = i;
      break;
    }
  }
  const lastDay = dates[dates.length - 1]!;
  return {
    max: worst,
    peak: dates[worstPeak]!,
    trough: dates[worstAt]!,
    recovered: rec >= 0 ? dates[rec]! : null,
    recoveryDays: days(dates[worstAt]!, rec >= 0 ? dates[rec]! : lastDay),
    current: series[series.length - 1]!,
    series,
  };
}

/** Return of each calendar month ("YYYY-MM"), from a growth series. */
export function monthlyReturns(dates: string[], level: number[]): Map<string, number> {
  const out = new Map<string, number>();
  let prevEnd: number | null = null;
  let startOfFirst = level[0] ?? 1;
  for (let i = 0; i < dates.length; i++) {
    const m = dates[i]!.slice(0, 7);
    const lastOfMonth = i === dates.length - 1 || dates[i + 1]!.slice(0, 7) !== m;
    if (!lastOfMonth) continue;
    const base = prevEnd ?? startOfFirst;
    if (base > 0) out.set(m, level[i]! / base - 1);
    prevEnd = level[i]!;
    startOfFirst = level[i]!;
  }
  return out;
}

/* ------------ Latest price ------------ */

/** Today's price of a holding: LTP if given, else the last close in the files. */
export function latestPrice(t: PriceTable | null, holding: string, ltp: number | null | undefined): number | null {
  if (ltp != null && ltp > 0) return ltp;
  if (!t) return null;
  const c = priceColumn(t, holding);
  return c ? priceAtOrBefore(c, c.length - 1) : null;
}

/* ------------ Exit check ------------ */

export interface ExitCheck {
  date: string;
  holding: string;
  units: number;
  /** Price sold at */
  price: number;
  /** Price now (LTP, else last close) */
  now: number;
  /** now / price − 1 */
  change: number;
  /** units × (now − price): positive = the units sold are worth more now */
  impact: number;
  /** Still holding some units of it */
  stillHeld: boolean;
}

export function exitChecks(orders: MarketOrder[], latest: (holding: string) => number | null, heldNow: Set<string>): ExitCheck[] {
  const out: ExitCheck[] = [];
  for (const o of orders) {
    if (o.type !== "Sell" || !o.price) continue;
    const now = latest(o.holding);
    if (now === null) continue;
    out.push({
      date: o.date,
      holding: o.holding,
      units: o.units,
      price: o.price,
      now,
      change: now / o.price - 1,
      impact: o.units * (now - o.price),
      stillHeld: heldNow.has(o.holding),
    });
  }
  return out.reverse(); // newest first
}

/* ------------ Buy timing ------------ */

export interface BuyTiming {
  date: string;
  holding: string;
  price: number;
  /** 50-day average close before the buy (null with fewer than 20 closes) */
  sma50: number | null;
  /** price / sma50 − 1: negative = bought below the average (on a dip) */
  vsSma: number | null;
  /** 52-week low and high before the buy */
  low: number | null;
  high: number | null;
  /** Where the price sat in that range: 0 = at the low, 1 = at the high */
  rangePos: number | null;
}

export function buyTimings(orders: MarketOrder[], t: PriceTable): BuyTiming[] {
  const out: BuyTiming[] = [];
  for (const o of orders) {
    if (o.type !== "Buy") continue;
    const col = priceColumn(t, o.holding);
    const row: BuyTiming = { date: o.date, holding: o.holding, price: o.price, sma50: null, vsSma: null, low: null, high: null, rangePos: null };
    if (col) {
      // Closes strictly before the order day
      const end = dayIndexAtOrBefore(t, o.date) - (t.dates[dayIndexAtOrBefore(t, o.date)] === o.date ? 1 : 0);
      const yearAgo = new Date(Date.parse(o.date) - 365 * 86400000).toISOString().slice(0, 10);
      const closes: number[] = [];
      const year: number[] = [];
      for (let i = end; i >= 0; i--) {
        const v = col[i]!;
        if (Number.isNaN(v)) continue;
        if (closes.length < 50) closes.push(v);
        if (t.dates[i]! >= yearAgo) year.push(v);
        else if (closes.length >= 50) break;
      }
      if (closes.length >= 20) {
        row.sma50 = sum(closes) / closes.length;
        row.vsSma = o.price / row.sma50 - 1;
      }
      if (year.length >= 20) {
        row.low = Math.min(...year);
        row.high = Math.max(...year);
        const span = row.high - row.low;
        row.rangePos = span > 0 ? Math.min(1, Math.max(0, (o.price - row.low) / span)) : null;
      }
    }
    out.push(row);
  }
  return out.reverse(); // newest first
}

/* ------------ Risk ------------ */

/** Daily returns of a price column over its last `n` trading days (both closes known). */
function dailyReturns(col: Float64Array, from: number): Map<number, number> {
  const out = new Map<number, number>();
  for (let i = Math.max(1, from); i < col.length; i++) {
    const a = col[i - 1]!;
    const b = col[i]!;
    if (!Number.isNaN(a) && !Number.isNaN(b) && a > 0) out.set(i, b / a - 1);
  }
  return out;
}

const mean = (a: number[]): number => (a.length ? sum(a) / a.length : 0);
function stdev(a: number[]): number {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(sum(a.map((x) => (x - m) ** 2)) / (a.length - 1));
}
function covariance(a: number[], b: number[]): number {
  if (a.length < 2) return 0;
  const ma = mean(a);
  const mb = mean(b);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i]! - ma) * (b[i]! - mb);
  return s / (a.length - 1);
}

/** Pairs of returns on the days both have one */
function aligned(x: Map<number, number>, y: Map<number, number>): [number[], number[]] {
  const a: number[] = [];
  const b: number[] = [];
  for (const [i, v] of x) {
    const w = y.get(i);
    if (w !== undefined) {
      a.push(v);
      b.push(w);
    }
  }
  return [a, b];
}

export interface HoldingRisk {
  holding: string;
  /** Yearly volatility (standard deviation of daily returns × √252) */
  vol: number | null;
  /** Moves vs NIFTY50: 1 = like the index, 1.3 = 30% bigger swings */
  beta: number | null;
  /** Largest fall from a peak in the last year */
  maxDrop: number | null;
  /** Days with a return in the last year */
  days: number;
}

export interface RiskReport {
  /** First day of the window, "YYYY-MM-DD" */
  from: string;
  holdings: HoldingRisk[];
  portfolio: { vol: number | null; beta: number | null };
  nifty: { vol: number | null };
  /** Correlations of the largest holdings, same order as `names` */
  names: string[];
  corr: (number | null)[][];
  /** Average correlation of all pairs among `names` */
  avgCorr: number | null;
}

const MIN_DAYS = 60;

/** Risk over the last year of prices (252 trading days). */
export function riskOf(t: PriceTable, holdings: string[], points: DailyPoint[], twr: number[], corrNames: string[]): RiskReport {
  const from = Math.max(1, t.dates.length - 252);
  const niftyCol = niftyColumn(t);
  const n = niftyCol ? dailyReturns(niftyCol, from) : new Map<number, number>();
  const nVar = n.size > 1 ? stdev([...n.values()]) ** 2 : 0;
  const rets = new Map<string, Map<number, number>>();
  const out: HoldingRisk[] = holdings.map((h) => {
    const c = priceColumn(t, h);
    if (!c) return { holding: h, vol: null, beta: null, maxDrop: null, days: 0 };
    const r = dailyReturns(c, from);
    rets.set(h, r);
    const vals = [...r.values()];
    let beta: number | null = null;
    if (nVar > 0) {
      const [a, b] = aligned(r, n);
      if (a.length >= MIN_DAYS) beta = covariance(a, b) / nVar;
    }
    // Largest fall over the window, from the closes themselves
    let peak = 0;
    let drop = 0;
    for (let i = from - 1; i < c.length; i++) {
      const v = c[i]!;
      if (Number.isNaN(v)) continue;
      if (v > peak) peak = v;
      else if (peak) drop = Math.min(drop, v / peak - 1);
    }
    return {
      holding: h,
      vol: vals.length >= MIN_DAYS ? stdev(vals) * Math.sqrt(252) : null,
      beta,
      maxDrop: vals.length >= MIN_DAYS ? drop : null,
      days: vals.length,
    };
  });

  // Portfolio: its own time-weighted daily returns on the same days
  const p = new Map<number, number>();
  const offset = t.dates.length - points.length; // points start later than the table
  for (let k = 1; k < points.length; k++) {
    const i = k + offset;
    if (i >= from && points[k - 1]!.value > 1) p.set(i, twr[k]! / twr[k - 1]! - 1);
  }
  const pVals = [...p.values()];
  let pBeta: number | null = null;
  if (nVar > 0) {
    const [a, b] = aligned(p, n);
    if (a.length >= MIN_DAYS) pBeta = covariance(a, b) / nVar;
  }

  const names = corrNames.filter((h) => (rets.get(h)?.size || 0) >= MIN_DAYS);
  const corr = names.map((a) =>
    names.map((b) => {
      if (a === b) return 1;
      const [x, y] = aligned(rets.get(a)!, rets.get(b)!);
      if (x.length < MIN_DAYS) return null;
      const sx = stdev(x);
      const sy = stdev(y);
      return sx && sy ? covariance(x, y) / (sx * sy) : null;
    }),
  );
  const pairs: number[] = [];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) if (corr[i]![j] != null) pairs.push(corr[i]![j]!);

  return {
    from: t.dates[from - 1] ?? t.dates[0]!,
    holdings: out,
    portfolio: { vol: pVals.length >= MIN_DAYS ? stdev(pVals) * Math.sqrt(252) : null, beta: pBeta },
    nifty: { vol: n.size >= MIN_DAYS ? stdev([...n.values()]) * Math.sqrt(252) : null },
    names,
    corr,
    avgCorr: pairs.length ? mean(pairs) : null,
  };
}

/* ------------ Watch list ------------ */

export interface WatchItem {
  holding: string;
  price: number;
  avg: number;
  /** price / avg − 1 */
  vsCost: number;
  high: number | null;
  low: number | null;
  /** price / high − 1 (≤ 0) */
  fromHigh: number | null;
  /** price / low − 1 (≥ 0) */
  fromLow: number | null;
  flags: ("belowCost" | "nearHigh" | "nearLow")[];
}

export const WATCH = { belowCost: -0.1, nearHigh: 0.03, nearLow: 0.05 };

export function watchList(t: PriceTable | null, held: { name: string; avg: number; ltp: number | null }[], today: string): WatchItem[] {
  const yearAgo = new Date(Date.parse(today) - 365 * 86400000).toISOString().slice(0, 10);
  const out: WatchItem[] = [];
  for (const h of held) {
    const price = latestPrice(t, h.name, h.ltp);
    if (price === null || !h.avg) continue;
    let high: number | null = null;
    let low: number | null = null;
    const c = t ? priceColumn(t, h.name) : null;
    if (t && c) {
      const year: number[] = [];
      for (let i = c.length - 1; i >= 0 && t.dates[i]! >= yearAgo; i--) if (!Number.isNaN(c[i]!)) year.push(c[i]!);
      if (year.length >= 20) {
        year.push(price);
        high = Math.max(...year);
        low = Math.min(...year);
      }
    }
    const item: WatchItem = {
      holding: h.name,
      price,
      avg: h.avg,
      vsCost: price / h.avg - 1,
      high,
      low,
      fromHigh: high ? price / high - 1 : null,
      fromLow: low ? price / low - 1 : null,
      flags: [],
    };
    if (item.vsCost <= WATCH.belowCost) item.flags.push("belowCost");
    if (item.fromHigh !== null && item.fromHigh >= -WATCH.nearHigh) item.flags.push("nearHigh");
    if (item.fromLow !== null && item.fromLow <= WATCH.nearLow) item.flags.push("nearLow");
    out.push(item);
  }
  return out;
}

/* ------------ Net worth ------------ */

/** Market value of the holdings at a month end, from the daily series (null before it starts). */
export function valueAt(points: DailyPoint[], iso: string): number | null {
  let lo = 0;
  let hi = points.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.d <= iso) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans >= 0 ? points[ans]!.value : null;
}
