import { CONFIG } from "./config";
import { getMarketData, marketSummary, mkDate, mkPct, mkPriceText, mkQty, mkSignPct, mkXirr } from "./market";
import {
  buyTimings,
  dailySeries,
  drawdownOf,
  exitChecks,
  latestPrice,
  monthlyReturns,
  riskOf,
  timeWeighted,
  valueAt,
  watchList,
  WATCH,
  type DailySeries,
  type Drawdown,
} from "./portfolio";
import { getPrices, type PriceTable } from "./prices";
import type { CashFlow, MarketData } from "./types";
import { $, NO_DATA_HTML, esc, money, moneyShort, moneySign, signedMoney, todayIso } from "./utils";

/* =========================================================================
marketInsights.ts
The blocks of the Market page that need daily prices (prices.ts), worked
out in portfolio.ts:

  Did I beat Nifty 50? ... your holdings vs the same buys and sells in
                           NIFTY50, every day (value, or ahead / behind)
  Drawdown ............... largest fall from a peak and the recovery
  Monthly returns ........ every month, yours or the index's
  Contribution to gain ... which holdings made (or lost) the money
  Watch list ............. far below cost, near a 52-week high or low
  Exit check ............. what sold holdings did after the sale
  Buy timing ............. buys vs the 50-day average and 52-week range
  Risk ................... volatility, beta, how holdings move together

Same building blocks as the rest of the page: .card, .graphtitle, filter
rows, the Month / Year style switch (.ov-period), the trend chart's time
frame buttons (.lc-range) and hover box (.line-tip), .legend, .mk-table.
========================================================================= */

const BLUE = "#2563eb"; // you (as the first line of the trend chart)
const ORANGE = "#ea580c"; // NIFTY50 (its second line)
const GREY = "#94a3b8"; // money put in
const TEAL = "#0f766e"; // gains (.mk-pos)
const AMBER = "#b45309"; // losses (.mk-neg)

type Range = "6M" | "1Y" | "3Y" | "Max";
const RANGES: Range[] = ["6M", "1Y", "3Y", "Max"];
const RANGE_DAYS: Record<Range, number> = { "6M": 183, "1Y": 365, "3Y": 1096, Max: Infinity };

export const piState: { range: Range; view: "value" | "gap"; monthly: "you" | "nifty" | "diff" } = {
  range: "Max",
  view: "value",
  monthly: "you",
};

/* ------------ Worked out once per market file and price table ------------ */

interface Insights {
  daily: DailySeries;
  dates: string[];
  twr: number[];
  niftyIdx: number[] | null;
  dd: Drawdown;
  niftyDd: Drawdown | null;
  you: Map<string, number>;
  nifty: Map<string, number> | null;
}

let memo: { data: MarketData; prices: PriceTable; today: string; value: Insights | null } | null = null;

/** The daily figures, or null without prices / orders inside the price dates. */
export function insights(): Insights | null {
  const data = getMarketData();
  const prices = getPrices();
  if (!data || !prices) return null;
  const today = todayIso();
  if (memo && memo.data === data && memo.prices === prices && memo.today === today) return memo.value;
  let value: Insights | null = null;
  const daily = dailySeries(data.orders, prices);
  if (daily && daily.points.length > 1) {
    const dates = daily.points.map((p) => p.d);
    const twr = timeWeighted(daily.points);
    const first = daily.points.find((p) => p.niftyLevel)?.niftyLevel ?? null;
    const niftyIdx = daily.hasNifty && first ? daily.points.map((p) => (p.niftyLevel ?? first) / first) : null;
    value = {
      daily,
      dates,
      twr,
      niftyIdx,
      dd: drawdownOf(dates, twr)!,
      niftyDd: niftyIdx ? drawdownOf(dates, niftyIdx) : null,
      you: monthlyReturns(dates, twr),
      nifty: niftyIdx ? monthlyReturns(dates, niftyIdx) : null,
    };
  }
  memo = { data, prices, today, value };
  return value;
}

/** Market value at a date (Net worth uses it for past month ends). */
export function marketValueOn(iso: string): number | null {
  const s = insights();
  if (!s) return null;
  const pts = s.daily.points;
  // Outside the daily prices (or more than a week past the last one): unknown
  if (iso < pts[0]!.d || Date.parse(iso) - Date.parse(pts[pts.length - 1]!.d) > 7 * 86400000) return null;
  return valueAt(pts, iso);
}

/* ------------ Small helpers ------------ */

const cls = (v: number): string => ["mk-neg", "", "mk-pos"][moneySign(v) + 1]!;
const pctCls = (v: number | null): string => (v === null || Math.abs(v) < 0.0005 ? "" : v < 0 ? "mk-neg" : "mk-pos");
const monthLabel = (iso: string): string => `${CONFIG.months[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const card = (id: string, title: string, desc: string, body: string, extra = ""): string =>
  `<section class="card card-gap${extra.replace(" card-gap", "")}" id="${id}"><div><div class="graphtitle"><b>${esc(title)}</b></div><div class="small">${desc}</div></div>${body}</section>`;
const stats = (items: [string, string, string?, string?][]): string =>
  `<div class="pi-stats">${items
    .map(([label, value, c, title]) => `<div class="pi-stat"${title ? ` title="${esc(title)}"` : ""}><span class="small">${esc(label)}</span><b class="${c || ""}">${esc(value)}</b></div>`)
    .join("")}</div>`;
const toggle = (name: string, label: string, items: [string, string][], on: string): string =>
  `<div class="mk-togglerow"><div class="ov-period" role="group" aria-label="${esc(label)}">${items
    .map(([v, t]) => `<button type="button" data-pi-${name}="${v}" class="${v === on ? "on" : ""}" aria-pressed="${v === on}">${esc(t)}</button>`)
    .join("")}</div></div>`;
const heat = (v: number, scale: number): string => {
  const a = Math.min(1, Math.abs(v) / scale) * 0.55 + 0.06;
  return v >= 0 ? `rgba(15,118,110,${a.toFixed(2)})` : `rgba(180,83,9,${a.toFixed(2)})`;
};

/* ------------ The blocks ------------ */

/** HTML of every block (or a short note while prices load / without them). */
export function insightsHtml(loading: boolean): string {
  const prices = getPrices();
  if (!prices) {
    return loading
      ? `<div class="small pi-note" id="piNote">Loading daily prices…</div>`
      : `<div class="small pi-note" id="piNote">No daily prices in the app yet (data/prices/*.csv): the blocks that need price history are hidden.</div>`;
  }
  const s = insights();
  if (!s) {
    return `<div class="small pi-note" id="piNote">The daily prices (${esc(mkDate(prices.dates[0]!))} to ${esc(mkDate(prices.dates[prices.dates.length - 1]!))}) do not cover your orders: no holding name matches a price column, or the orders are all after the last price.</div>`;
  }
  const notes: string[] = [];
  if (s.daily.noColumn.length) notes.push(`No price column for ${s.daily.noColumn.map(esc).join(", ")}: valued at their order prices.`);
  if (s.daily.beforeFirstPrice.length) notes.push(`Bought before their first price in the files (valued at the order price until then): ${s.daily.beforeFirstPrice.map(esc).join(", ")}.`);
  const note = `<div class="small pi-note" id="piNote">Daily prices ${esc(mkDate(prices.dates[0]!))} to ${esc(mkDate(prices.dates[prices.dates.length - 1]!))}. ${notes.join(" ")}</div>`;
  return `${note}
    ${niftyHtml(s)}
    ${drawdownHtml(s)}
    ${monthlyHtml(s)}
    ${contributionHtml()}
    ${watchHtml(prices)}
    ${exitHtml(prices)}
    ${timingHtml(prices)}
    ${riskHtml(prices, s)}`;
}

/** After the HTML is on the page: the charts that need the width. */
export function drawInsights(): void {
  const s = insights();
  if (!s || !document.getElementById("piNiftyChart")) return;
  drawNifty(s);
  drawDrawdown(s);
}

/** Clicks of the blocks (the page's own click handler passes them on). Returns true when handled. */
export function handleInsightClick(target: Element): boolean {
  const b = target.closest<HTMLElement>("[data-pi-range],[data-pi-view],[data-pi-monthly]");
  if (!b) return false;
  const d = b.dataset;
  const s = insights();
  if (!s) return true;
  if (d.piRange) {
    piState.range = d.piRange as Range;
    $("piRanges").innerHTML = rangeButtons();
    drawNifty(s);
  } else if (d.piView) {
    piState.view = d.piView as "value" | "gap";
    setOn(b);
    drawNifty(s);
  } else if (d.piMonthly) {
    piState.monthly = d.piMonthly as "you" | "nifty" | "diff";
    setOn(b);
    $("piMonthlyBody").innerHTML = monthlyTable(s);
  }
  return true;
}

function setOn(b: HTMLElement): void {
  b.parentElement!.querySelectorAll("button").forEach((x) => {
    x.classList.toggle("on", x === b);
    x.setAttribute("aria-pressed", String(x === b));
  });
}

/* ---- Did I beat Nifty 50? ---- */

const rangeButtons = (): string =>
  RANGES.map((r) => `<button type="button" class="lc-range" data-pi-range="${r}" aria-pressed="${r === piState.range}">${r}</button>`).join("");

function niftyHtml(s: Insights): string {
  const pts = s.daily.points;
  const last = pts[pts.length - 1]!;
  if (!s.daily.hasNifty || last.nifty === null) {
    return card("piNifty", "Did I beat Nifty 50?", "Needs a NIFTY50 column in the price files.", `<div class="small nodata">No NIFTY50 prices.</div>`, " card-gap");
  }
  const gap = last.value - last.nifty;
  const ahead = pts.filter((p) => p.nifty !== null && p.value >= p.nifty).length;
  const data = getMarketData()!;
  const flows = data.orders.filter((o) => o.date <= last.d).map((o): CashFlow => ({ d: o.date, v: o.type === "Buy" ? -o.value : o.value }));
  const youX = mkXirr([...flows, { d: last.d, v: last.value }]);
  const niftyX = mkXirr([...flows, { d: last.d, v: last.nifty }]);
  const head = stats([
    ["Your holdings", money(last.value)],
    ["Same money in Nifty 50", money(last.nifty)],
    [gap >= 0 ? "You are ahead by" : "You are behind by", money(Math.abs(gap)), cls(gap)],
    ["Your XIRR · Nifty's", `${mkPct(youX)} · ${mkPct(niftyX)}`, pctCls(youX !== null && niftyX !== null ? youX - niftyX : null), "Yearly return of the same buys and sells: in your holdings, and in NIFTY50"],
    ["Days ahead of Nifty", `${mkPct(ahead / pts.length, 0)}`, "", `${ahead} of ${pts.length} trading days`],
  ]);
  return card(
    "piNifty",
    "Did I beat Nifty 50?",
    `Every trading day: your holdings vs the same buys and sells made in NIFTY50 on the same days, as of ${esc(mkDate(last.d))}.`,
    `${head}
    <div class="filters chart-filters">
      <div class="ov-period" role="group" aria-label="Show">${(
        [
          ["value", "Value"],
          ["gap", "Ahead / behind"],
        ] as [string, string][]
      )
        .map(([v, t]) => `<button type="button" data-pi-view="${v}" class="${v === piState.view ? "on" : ""}" aria-pressed="${v === piState.view}">${t}</button>`)
        .join("")}</div>
      <div class="lc-ranges" id="piRanges" role="group" aria-label="Time frame">${rangeButtons()}</div>
    </div>
    <div id="piNiftyChart" class="line-box" role="img" aria-label="Your holdings and the same money in NIFTY50, every day"></div>
    <div class="legend" id="piNiftyLegend"></div>`,
    " card-gap",
  );
}

function drawNifty(s: Insights): void {
  const pts = s.daily.points;
  if (!pts.length || pts[pts.length - 1]!.nifty === null) return;
  const lastDay = pts[pts.length - 1]!.d;
  const from = RANGE_DAYS[piState.range] === Infinity ? "" : new Date(Date.parse(lastDay) - RANGE_DAYS[piState.range] * 86400000).toISOString().slice(0, 10);
  const shown = pts.filter((p) => p.d >= from);
  const dates = shown.map((p) => p.d);
  const legend = $("piNiftyLegend");
  if (piState.view === "value") {
    lineChart($("piNiftyChart"), {
      dates,
      series: [
        { name: "Your holdings", color: BLUE, values: shown.map((p) => p.value), area: true },
        { name: "Same money in Nifty 50", color: ORANGE, values: shown.map((p) => p.nifty) },
        { name: "Money put in", color: GREY, values: shown.map((p) => p.net), dash: true },
      ],
      fmt: money,
      axis: moneyShort,
      zero: true,
    });
    legend.innerHTML = legendHtml([
      ["Your holdings", BLUE],
      ["Same money in Nifty 50", ORANGE],
      ["Money put in (buys − sells)", GREY],
    ]);
  } else {
    const gap = shown.map((p) => p.value - (p.nifty ?? 0));
    lineChart($("piNiftyChart"), {
      dates,
      series: [
        { name: "Ahead of Nifty", color: TEAL, values: gap.map((g) => Math.max(0, g)), area: true, hideTip: true, width: 0 },
        { name: "Behind Nifty", color: AMBER, values: gap.map((g) => Math.min(0, g)), area: true, hideTip: true, width: 0 },
        { name: "You − Nifty", color: "#334155", values: gap, width: 1.2, signed: true },
      ],
      fmt: money,
      axis: moneyShort,
      zero: true,
    });
    legend.innerHTML = legendHtml([
      ["Ahead of Nifty", TEAL],
      ["Behind Nifty", AMBER],
    ]);
  }
}

const legendHtml = (items: [string, string][]): string =>
  items.map(([t, c]) => `<span class="legend-btn"><span class="legend-swatch" style="background:${c}"></span>${esc(t)}</span>`).join("");

/* ---- Drawdown ---- */

function drawdownHtml(s: Insights): string {
  const d = s.dd;
  const rec = d.recovered ? `${d.recoveryDays} days (back on ${mkDate(d.recovered)})` : `not yet (${d.recoveryDays} days so far)`;
  return card(
    "piDrawdown",
    "Drawdown",
    "How far your holdings fell from their highest point, with buys and sells taken out (growth of each rupee kept invested).",
    `${stats([
      ["Largest fall", mkSignPct(d.max), "mk-neg", `From ${mkDate(d.peak)} to ${mkDate(d.trough)}`],
      ["Peak → bottom", `${mkDate(d.peak)} → ${mkDate(d.trough)}`],
      ["Recovery", rec],
      ["Below the peak now", mkSignPct(d.current), d.current < -0.0005 ? "mk-neg" : ""],
      ...(s.niftyDd ? ([["Nifty's largest fall", mkSignPct(s.niftyDd.max), "", `From ${mkDate(s.niftyDd.peak)} to ${mkDate(s.niftyDd.trough)}`]] as [string, string, string, string][]) : []),
    ])}
    <div id="piDdChart" class="line-box" role="img" aria-label="Fall from the highest point, every day"></div>
    <div class="legend">${legendHtml(s.niftyDd ? [["You", BLUE], ["Nifty 50", ORANGE]] : [["You", BLUE]])}</div>`,
  );
}

function drawDrawdown(s: Insights): void {
  lineChart($("piDdChart"), {
    dates: s.dates,
    series: [
      { name: "You", color: BLUE, values: s.dd.series, area: true },
      ...(s.niftyDd ? [{ name: "Nifty 50", color: ORANGE, values: s.niftyDd.series }] : []),
    ],
    fmt: (v) => mkSignPct(v),
    axis: (v) => mkPct(v, 0),
    zero: true,
    small: true,
  });
}

/* ---- Monthly returns ---- */

function monthlyHtml(s: Insights): string {
  const list = [...s.you.entries()];
  const best = list.reduce((a, b) => (b[1] > a[1] ? b : a));
  const worst = list.reduce((a, b) => (b[1] < a[1] ? b : a));
  const up = list.filter(([, v]) => v > 0).length;
  const beat = s.nifty ? list.filter(([m, v]) => s.nifty!.has(m) && v > s.nifty!.get(m)!).length : null;
  const items: [string, string][] = [
    ["you", "You"],
    ...(s.nifty ? ([["nifty", "Nifty 50"], ["diff", "You − Nifty"]] as [string, string][]) : []),
  ];
  return card(
    "piMonthly",
    "Monthly returns",
    "Return of every month, with buys and sells taken out. Hover a month for both figures.",
    `${stats([
      ["Best month", `${mkSignPct(best[1])} · ${monthLabel(best[0] + "-01")}`, "mk-pos"],
      ["Worst month", `${mkSignPct(worst[1])} · ${monthLabel(worst[0] + "-01")}`, "mk-neg"],
      ["Months up", `${up} of ${list.length}`],
      ...(beat !== null ? ([["Months you beat Nifty", `${beat} of ${list.length}`]] as [string, string][]) : []),
    ])}
    ${toggle("monthly", "Show", items, piState.monthly)}
    <div class="mk-tablewrap pi-tablewrap" id="piMonthlyBody">${monthlyTable(s)}</div>`,
  );
}

function monthlyTable(s: Insights): string {
  const pick = (m: string): number | null => {
    const y = s.you.get(m);
    const n = s.nifty?.get(m);
    if (piState.monthly === "nifty") return n ?? null;
    if (piState.monthly === "diff") return y !== undefined && n !== undefined ? y - n : null;
    return y ?? null;
  };
  const years = [...new Set([...s.you.keys()].map((m) => m.slice(0, 4)))].sort().reverse();
  const rows = years
    .map((y) => {
      let yearLevel = 1;
      let any = false;
      const cells = CONFIG.months
        .map((name, i) => {
          const m = `${y}-${String(i + 1).padStart(2, "0")}`;
          const v = pick(m);
          if (v === null) return `<td class="num pi-cell"></td>`;
          any = true;
          if (piState.monthly !== "diff") yearLevel *= 1 + v;
          const yv = s.you.get(m);
          const nv = s.nifty?.get(m);
          const tip = `${name} ${y}: you ${yv === undefined ? "–" : mkSignPct(yv)}${nv === undefined ? "" : `, Nifty ${mkSignPct(nv)}`}`;
          return `<td class="num pi-cell" style="background:${heat(v, 0.08)}" title="${esc(tip)}">${esc(mkSignPct(v).replace("%", ""))}</td>`;
        })
        .join("");
      let total = "";
      if (any && piState.monthly !== "diff") total = mkSignPct(yearLevel - 1);
      else if (any) {
        // You − Nifty for the year: compounded each, then the difference
        let a = 1;
        let b = 1;
        CONFIG.months.forEach((_, i) => {
          const m = `${y}-${String(i + 1).padStart(2, "0")}`;
          const yv = s.you.get(m);
          const nv = s.nifty?.get(m);
          if (yv !== undefined && nv !== undefined) {
            a *= 1 + yv;
            b *= 1 + nv;
          }
        });
        total = mkSignPct(a - b);
      }
      return `<tr><td>${y}</td>${cells}<td class="num"><b>${esc(total)}</b></td></tr>`;
    })
    .join("");
  return `<table class="mk-table pi-mgrid"><thead><tr><th>Year</th>${CONFIG.months.map((m) => `<th class="num">${m}</th>`).join("")}<th class="num">Year</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="small pi-foot">Figures in %. ${piState.monthly === "diff" ? "Teal = you did better than Nifty that month." : "Teal = up, amber = down."}</div>`;
}

/* ---- Contribution to gain ---- */

function contributionHtml(): string {
  const s = marketSummary();
  const list = s.all
    .map((h) => ({ name: h.name, gain: h.realised + (h.qty > 1e-9 ? h.pnl : 0), held: h.qty > 1e-9 }))
    .filter((h) => Math.abs(h.gain) >= 0.5)
    .sort((a, b) => b.gain - a.gain);
  if (!list.length) return card("piContrib", "Contribution to gain", "", NO_DATA_HTML);
  const total = list.reduce((t, h) => t + h.gain, 0);
  const gains = list.filter((h) => h.gain > 0);
  const top5 = gains.slice(0, 5).reduce((t, h) => t + h.gain, 0);
  const allGains = gains.reduce((t, h) => t + h.gain, 0);
  const top = Math.max(...list.map((h) => Math.abs(h.gain)));
  const rows = list
    .map((h) => {
      const w = (Math.abs(h.gain) / top) * 50;
      const bar = h.gain >= 0 ? `<span class="pi-hfill" style="left:50%;width:${w.toFixed(1)}%;background:${TEAL}"></span>` : `<span class="pi-hfill" style="left:${(50 - w).toFixed(1)}%;width:${w.toFixed(1)}%;background:${AMBER}"></span>`;
      return `<tr data-holding="${esc(h.name)}"><td><button type="button" class="mk-link" data-holding="${esc(h.name)}" title="${esc(h.name)}">${esc(h.name)}</button>${h.held ? "" : ' <span class="pi-tag">sold</span>'}</td><td class="pi-hbar"><span class="pi-htrack">${bar}</span></td><td class="num ${cls(h.gain)}">${esc(signedMoney(h.gain))}</td></tr>`;
    })
    .join("");
  return card(
    "piContrib",
    "Contribution to gain",
    `Profit or loss of each holding: booked on sales plus unrealised on what is held (dividends not included). ${
      allGains > 0 ? `<b>Top 5 made ${esc(mkPct(top5 / allGains, 0))} of all gains.</b>` : ""
    }`,
    `${stats([
      ["Total gain", signedMoney(total), cls(total)],
      ["Holdings in profit", `${gains.length} of ${list.length}`],
    ])}
    <div class="mk-tablewrap pi-tablewrap"><table class="mk-table"><thead><tr><th>Holding</th><th class="pi-hbar"></th><th class="num">Gain</th></tr></thead><tbody>${rows}</tbody>
      <tfoot><tr><td>Total</td><td></td><td class="num ${cls(total)}">${esc(signedMoney(total))}</td></tr></tfoot></table></div>`,
  );
}

/* ---- Watch list ---- */

function watchHtml(prices: PriceTable): string {
  const s = marketSummary();
  const items = watchList(
    prices,
    s.held.map((h) => ({ name: h.name, avg: h.avg, ltp: h.ltp })),
    todayIso(),
  ).filter((w) => w.flags.length);
  const tag = (f: string): string =>
    f === "belowCost" ? '<span class="pi-tag pi-tag-warn">below cost</span>' : f === "nearHigh" ? '<span class="pi-tag pi-tag-good">near 52-wk high</span>' : '<span class="pi-tag pi-tag-warn">near 52-wk low</span>';
  const rows = items
    .sort((a, b) => a.vsCost - b.vsCost)
    .map(
      (w) =>
        `<tr data-holding="${esc(w.holding)}"><td><button type="button" class="mk-link" data-holding="${esc(w.holding)}" title="${esc(w.holding)}">${esc(w.holding)}</button></td><td class="num">${esc(mkPriceText(w.price))}</td><td class="num ${pctCls(w.vsCost)}">${esc(mkSignPct(w.vsCost))}</td><td class="num">${w.fromHigh === null ? "–" : esc(mkSignPct(w.fromHigh))}</td><td class="num">${w.fromLow === null ? "–" : esc(mkSignPct(w.fromLow))}</td><td>${w.flags.map(tag).join(" ")}</td></tr>`,
    )
    .join("");
  return card(
    "piWatch",
    "Watch list",
    `Holdings at least ${Math.abs(WATCH.belowCost * 100)}% below your average cost, within ${WATCH.nearHigh * 100}% of their 52-week high, or within ${WATCH.nearLow * 100}% of their 52-week low. Price = LTP, else the last close.`,
    items.length
      ? `<div class="mk-tablewrap pi-tablewrap"><table class="mk-table"><thead><tr><th>Holding</th><th class="num">Price</th><th class="num">vs avg cost</th><th class="num">From 52-wk high</th><th class="num">From 52-wk low</th><th>Why</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<div class="small nodata">Nothing to flag today.</div>`,
  );
}

/* ---- Exit check ---- */

function exitHtml(prices: PriceTable): string {
  const s = marketSummary();
  const data = getMarketData()!;
  const ltp = new Map([...data.info].map(([k, v]) => [k, v.ltp]));
  const heldNow = new Set(s.held.map((h) => h.name));
  const list = exitChecks(data.orders, (h) => latestPrice(prices, h, ltp.get(h)), heldNow);
  if (!list.length) return card("piExit", "Exit check", "What each holding you sold did after the sale.", `<div class="small nodata">No sales yet.</div>`);
  const total = list.reduce((t, e) => t + e.impact, 0);
  const rising = list.filter((e) => e.change > 0).length;
  const rows = list
    .map(
      (e) =>
        `<tr data-holding="${esc(e.holding)}"><td>${esc(mkDate(e.date))}</td><td><button type="button" class="mk-link" data-holding="${esc(e.holding)}" title="${esc(e.holding)}">${esc(e.holding)}</button>${e.stillHeld ? "" : ' <span class="pi-tag">sold out</span>'}</td><td class="num">${esc(mkQty(e.units))}</td><td class="num">${esc(mkPriceText(e.price))}</td><td class="num">${esc(mkPriceText(e.now))}</td><td class="num">${esc(mkSignPct(e.change))}</td><td class="num ${e.impact > 0.5 ? "mk-neg" : e.impact < -0.5 ? "mk-pos" : ""}">${esc(signedMoney(e.impact))}</td></tr>`,
    )
    .join("");
  return card(
    "piExit",
    "Exit check",
    "What you sold is worth today. Amber = it rose after you sold (selling cost you that much); teal = it fell (the sale saved that much).",
    `${stats([
      ["Sales that rose afterwards", `${rising} of ${list.length}`],
      [total >= 0 ? "Units sold are worth more by" : "Sales saved you", money(Math.abs(total)), total > 0.5 ? "mk-neg" : total < -0.5 ? "mk-pos" : ""],
    ])}
    <div class="mk-tablewrap pi-tablewrap"><table class="mk-table"><thead><tr><th>Sold on</th><th>Holding</th><th class="num">Units</th><th class="num">Sold at</th><th class="num">Now</th><th class="num">Since sale</th><th class="num">Effect</th></tr></thead><tbody>${rows}</tbody>
      <tfoot><tr><td>Total</td><td></td><td></td><td></td><td></td><td></td><td class="num ${total > 0.5 ? "mk-neg" : total < -0.5 ? "mk-pos" : ""}">${esc(signedMoney(total))}</td></tr></tfoot></table></div>`,
  );
}

/* ---- Buy timing ---- */

function timingHtml(prices: PriceTable): string {
  const list = buyTimings(getMarketData()!.orders, prices);
  const withSma = list.filter((b) => b.vsSma !== null);
  const withRange = list.filter((b) => b.rangePos !== null);
  if (!withSma.length && !withRange.length) return card("piTiming", "Buy timing", "", `<div class="small nodata">Not enough price history before your buys.</div>`);
  const dips = withSma.filter((b) => b.vsSma! < 0).length;
  const avgPos = withRange.reduce((t, b) => t + b.rangePos!, 0) / (withRange.length || 1);
  const avgVs = withSma.reduce((t, b) => t + b.vsSma!, 0) / (withSma.length || 1);
  const rows = list
    .map((b) => {
      const pos = b.rangePos;
      const range =
        pos === null
          ? "–"
          : `<span class="pi-range" title="${esc(`52-week low ${mkPriceText(b.low!)}, high ${mkPriceText(b.high!)}`)}"><span class="pi-range-dot" style="left:${(pos * 100).toFixed(1)}%"></span></span> ${esc(mkPct(pos, 0))}`;
      return `<tr data-holding="${esc(b.holding)}"><td>${esc(mkDate(b.date))}</td><td><button type="button" class="mk-link" data-holding="${esc(b.holding)}" title="${esc(b.holding)}">${esc(b.holding)}</button></td><td class="num">${esc(mkPriceText(b.price))}</td><td class="num">${b.sma50 === null ? "–" : esc(mkPriceText(b.sma50))}</td><td class="num ${b.vsSma === null ? "" : b.vsSma < 0 ? "mk-cheap" : "mk-dear"}">${b.vsSma === null ? "–" : esc(mkSignPct(b.vsSma))}</td><td class="pi-rangecell">${range}</td></tr>`;
    })
    .join("");
  return card(
    "piTiming",
    "Buy timing",
    "Each buy vs the 50-day average price before it (green = bought below it, on a dip) and where it sat in its 52-week range (0% = at the low, 100% = at the high).",
    `${stats([
      ["Bought below the 50-day average", `${dips} of ${withSma.length} (${mkPct(withSma.length ? dips / withSma.length : 0, 0)})`],
      ["Average vs 50-day average", mkSignPct(avgVs), avgVs < 0 ? "mk-cheap" : "mk-dear"],
      ["Average spot in 52-week range", mkPct(avgPos, 0)],
    ])}
    <div class="mk-tablewrap pi-tablewrap"><table class="mk-table"><thead><tr><th>Date</th><th>Holding</th><th class="num">Paid</th><th class="num">50-day avg</th><th class="num">vs avg</th><th>52-week range</th></tr></thead><tbody>${rows}</tbody></table></div>`,
  );
}

/* ---- Risk ---- */

function riskHtml(prices: PriceTable, s: Insights): string {
  const sum = marketSummary();
  const held = [...sum.held].sort((a, b) => b.current - a.current);
  const r = riskOf(
    prices,
    held.map((h) => h.name),
    s.daily.points,
    s.twr,
    held.slice(0, 10).map((h) => h.name),
  );
  const share = new Map(held.map((h) => [h.name, h.share]));
  const fmtBeta = (b: number | null) => (b === null ? "–" : b.toFixed(2));
  const rows = r.holdings
    .map(
      (h) =>
        `<tr data-holding="${esc(h.holding)}"><td><button type="button" class="mk-link" data-holding="${esc(h.holding)}" title="${esc(h.holding)}">${esc(h.holding)}</button></td><td class="num">${esc(mkPct(share.get(h.holding) ?? 0))}</td><td class="num">${h.vol === null ? "–" : esc(mkPct(h.vol, 0))}</td><td class="num">${esc(fmtBeta(h.beta))}</td><td class="num">${h.maxDrop === null ? "–" : esc(mkSignPct(h.maxDrop))}</td></tr>`,
    )
    .join("");
  const corrCell = (v: number | null, a: string, b: string): string =>
    v === null
      ? `<td class="num pi-cell"></td>`
      : `<td class="num pi-cell" style="background:rgba(37,99,235,${(Math.max(0, v) * 0.55 + 0.04).toFixed(2)})" title="${esc(`${a} and ${b}: ${v.toFixed(2)}`)}">${v.toFixed(2)}</td>`;
  const corr = r.names.length >= 2
    ? `<div class="graphtitle pi-subtitle"><b>How your largest holdings move together</b></div>
       <div class="small">Correlation of daily returns: 1 = always move together, 0 = unrelated, below 0 = opposite. Many dark cells = less real diversification.</div>
       <div class="mk-tablewrap"><table class="mk-table pi-mgrid pi-corr"><thead><tr><th></th>${r.names.map((n) => `<th class="num" title="${esc(n)}">${esc(n)}</th>`).join("")}</tr></thead><tbody>${r.names
         .map((a, i) => `<tr><td title="${esc(a)}">${esc(a)}</td>${r.corr[i]!.map((v, j) => corrCell(v, a, r.names[j]!)).join("")}</tr>`)
         .join("")}</tbody></table></div>`
    : "";
  const avg = r.avgCorr;
  return card(
    "piRisk",
    "Risk",
    `Last year of prices (from ${esc(mkDate(r.from))}). Volatility = how much the price swings in a year; beta = how strongly it follows NIFTY50 (1 = like the index, above 1 = bigger swings).`,
    `${stats([
      ["Your volatility", r.portfolio.vol === null ? "–" : mkPct(r.portfolio.vol, 1)],
      ["Nifty 50 volatility", r.nifty.vol === null ? "–" : mkPct(r.nifty.vol, 1)],
      ["Your beta", fmtBeta(r.portfolio.beta)],
      ["Average correlation (top 10)", avg === null ? "–" : avg.toFixed(2), "", "0 to 0.3 = well spread, above 0.6 = they mostly move together"],
    ])}
    <div class="mk-tablewrap pi-tablewrap"><table class="mk-table"><thead><tr><th>Holding</th><th class="num">Share</th><th class="num">Volatility</th><th class="num">Beta</th><th class="num">Largest fall</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${corr}`,
    " card-gap",
  );
}

/* ------------ A line chart in the style of the trend chart ------------ */

interface Series {
  name: string;
  color: string;
  values: (number | null)[];
  area?: boolean;
  dash?: boolean;
  width?: number;
  /** Left out of the hover box */
  hideTip?: boolean;
  /** Show with a + / − sign in the hover box */
  signed?: boolean;
}

interface ChartSpec {
  dates: string[];
  series: Series[];
  /** Hover box text */
  fmt: (v: number) => string;
  /** Axis text */
  axis: (v: number) => string;
  /** Keep 0 inside the scale */
  zero?: boolean;
  /** A lower chart (inside a pair) */
  small?: boolean;
}

function niceStep(span: number): number {
  const raw = span / 4;
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

export function lineChart(box: HTMLElement, spec: ChartSpec): void {
  const n = spec.dates.length;
  if (!n) {
    box.innerHTML = NO_DATA_HTML;
    return;
  }
  const W = Math.max(280, box.clientWidth || 700);
  const H = spec.small ? (W < 520 ? 190 : 210) : W < 520 ? 205 : 250;
  const all = spec.series.flatMap((s) => s.values.filter((v): v is number => v !== null && Number.isFinite(v)));
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (spec.zero) {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  if (hi === lo) hi = lo + 1;
  const step = niceStep(hi - lo);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);

  const axisW = Math.max(CONFIG.chartAxisWidth, Math.max(...ticks.map((t) => spec.axis(t).length)) * 6 + 10);
  const padT = 10;
  const base = H - 30;
  const plotH = base - padT;
  const plotL = axisW;
  const plotW = W - plotL - 4;
  // Thin out the days so there are at most ~2 points per pixel
  const stride = Math.max(1, Math.floor(n / (plotW * 1.5)));
  const idx: number[] = [];
  for (let i = 0; i < n; i += stride) idx.push(i);
  if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
  const xOf = (i: number) => plotL + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const yOf = (v: number) => base - ((v - lo) / (hi - lo)) * plotH;
  const font = 'font-size="10" font-family="IBM Plex Sans, Arial, sans-serif" fill="#64748b"';

  let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" style="touch-action:pan-y" aria-hidden="true">`;
  ticks.forEach((t) => {
    const y = yOf(t);
    svg += `<line x1="${plotL}" y1="${y.toFixed(1)}" x2="${W - 4}" y2="${y.toFixed(1)}" stroke="${Math.abs(t) < step / 1e6 ? "#94a3b8" : "#e2e8f0"}"/>`;
    svg += `<text x="${plotL - 6}" y="${y.toFixed(1)}" dy="0.35em" text-anchor="end" ${font}>${esc(spec.axis(t))}</text>`;
  });
  // Date labels: years for long spans, months otherwise, about 6 of them
  const spanDays = (Date.parse(spec.dates[n - 1]!) - Date.parse(spec.dates[0]!)) / 86400000;
  const byYear = spanDays > 900;
  const marks: [number, string][] = [];
  for (let i = 1; i < n; i++) {
    const a = spec.dates[i - 1]!;
    const b = spec.dates[i]!;
    if (byYear ? a.slice(0, 4) !== b.slice(0, 4) : a.slice(0, 7) !== b.slice(0, 7)) marks.push([i, byYear ? b.slice(0, 4) : `${CONFIG.months[Number(b.slice(5, 7)) - 1]} ${b.slice(2, 4)}`]);
  }
  const every = Math.max(1, Math.ceil(marks.length / Math.max(3, Math.floor(plotW / 90))));
  marks.forEach(([i, text], k) => {
    const x = xOf(i);
    svg += `<line x1="${x.toFixed(1)}" y1="${base}" x2="${x.toFixed(1)}" y2="${base + 4}" stroke="#cbd5e1"/>`;
    if (k % every === 0) svg += `<text x="${x.toFixed(1)}" y="${base + 18}" text-anchor="middle" ${font}>${esc(text)}</text>`;
  });
  const zeroY = yOf(Math.max(lo, Math.min(hi, 0)));
  spec.series.forEach((s) => {
    let d = "";
    let open = false;
    let firstX = 0;
    let lastX = 0;
    idx.forEach((i) => {
      const v = s.values[i];
      if (v === null || v === undefined || !Number.isFinite(v)) {
        open = false;
        return;
      }
      const x = xOf(i);
      d += `${open ? "L" : "M"}${x.toFixed(1)} ${yOf(v).toFixed(1)}`;
      if (!firstX) firstX = x;
      lastX = x;
      open = true;
    });
    if (!d) return;
    if (s.area) svg += `<path d="${d} L${lastX.toFixed(1)} ${zeroY.toFixed(1)} L${(firstX || plotL).toFixed(1)} ${zeroY.toFixed(1)} Z" fill="${s.color}" fill-opacity="${s.width === 0 ? 0.25 : 0.1}"/>`;
    if (s.width !== 0) svg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width ?? 2}" stroke-linejoin="round" stroke-linecap="round"${s.dash ? ' stroke-dasharray="5 4"' : ""}/>`;
  });
  const tipSeries = spec.series.filter((s) => !s.hideTip);
  svg += `<g class="pi-hover" style="display:none"><line y1="${padT}" y2="${base}" stroke="#94a3b8" stroke-dasharray="3 3"/>`;
  tipSeries.forEach((s) => (svg += `<circle r="4" fill="${s.color}" stroke="#fff" stroke-width="1.5"/>`));
  svg += `</g></svg><div class="line-tip" hidden></div>`;
  box.innerHTML = svg;

  const svgEl = box.querySelector("svg")!;
  const hover = box.querySelector<SVGGElement>(".pi-hover")!;
  const tip = box.querySelector<HTMLElement>(".line-tip")!;
  const show = (e: PointerEvent) => {
    const x = e.clientX - svgEl.getBoundingClientRect().left;
    const i = Math.max(0, Math.min(n - 1, Math.round(((x - plotL) / plotW) * (n - 1))));
    const bx = xOf(i);
    hover.style.display = "";
    const line = hover.firstChild as SVGLineElement;
    line.setAttribute("x1", String(bx));
    line.setAttribute("x2", String(bx));
    const circles = [...hover.querySelectorAll("circle")];
    tipSeries.forEach((s, k) => {
      const v = s.values[i];
      circles[k]!.style.display = v == null ? "none" : "";
      if (v != null) {
        circles[k]!.setAttribute("cx", String(bx));
        circles[k]!.setAttribute("cy", String(yOf(v)));
      }
    });
    tip.innerHTML =
      `<b>${esc(mkDate(spec.dates[i]!))}</b>` +
      tipSeries
        .map((s) => {
          const v = s.values[i];
          if (v == null) return "";
          const text = s.signed ? `${v >= 0 ? "+" : "−"}${spec.fmt(Math.abs(v))}` : spec.fmt(v);
          return `<div><i class="lc-dot" style="background:${s.color}"></i>${esc(s.name)}: ${esc(text)}</div>`;
        })
        .join("");
    tip.hidden = false;
    const left = bx + 12 + tip.offsetWidth > W ? bx - 12 - tip.offsetWidth : bx + 12;
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${padT}px`;
  };
  const hide = () => {
    hover.style.display = "none";
    tip.hidden = true;
  };
  svgEl.onpointermove = show;
  svgEl.onpointerdown = show;
  svgEl.onpointerleave = hide;
  svgEl.onpointercancel = hide;
}
