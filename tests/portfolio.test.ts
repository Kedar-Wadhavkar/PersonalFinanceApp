/* Daily prices (prices.ts) and what is worked out from them (portfolio.ts). */
import { describe, expect, it } from "vitest";
import { buildPriceTable, priceColumn, priceDate, priceValue } from "../src/prices";
import { buyTimings, dailySeries, drawdownOf, exitChecks, latestPrice, monthlyReturns, timeWeighted, valueAt, watchList } from "../src/portfolio";
import type { MarketOrder } from "../src/types";

const order = (date: string, type: "Buy" | "Sell", holding: string, units: number, price: number): MarketOrder => ({
  date,
  type,
  holding,
  units,
  price,
  value: units * price,
  charges: 0,
  index: null,
  eqUnits: null,
});

describe("reading the price files", () => {
  it("reads dates and prices, blanks and zeros are no price", () => {
    expect(priceDate("03-10-2022")).toBe("2022-10-03");
    expect(priceDate("3/1/2024")).toBe("2024-01-03");
    expect(priceDate("2024-02-30")).toBeNull();
    expect(priceValue("1,234.50")).toBe(1234.5);
    expect(priceValue("")).toBeNaN();
    expect(priceValue("0")).toBeNaN();
    expect(priceValue("NaN")).toBeNaN();
  });

  it("joins several files by date; the file named last wins", () => {
    const t = buildPriceTable([
      { name: "b.csv", text: "Date,NIFTY50,TCS\r\n02-01-2024,100,10\r\n03-01-2024,101,\r\n" },
      { name: "a.csv", text: "Date,TCS,Bajaj Finance\n01-01-2024,9,50\n02-01-2024,99,51\n" },
    ]);
    expect(t.dates).toEqual(["2024-01-01", "2024-01-02", "2024-01-03"]);
    expect([...priceColumn(t, "TCS")!]).toEqual([9, 10, NaN]);
    // Case, spaces and punctuation are ignored when matching names
    expect(priceColumn(t, "BAJAJ-FINANCE")![1]).toBe(51);
    expect(priceColumn(t, "INFY")).toBeNull();
  });
});

// Five trading days; the index and AAA both rise 10% then fall
const T = buildPriceTable([
  {
    name: "p.csv",
    text: ["Date,NIFTY50,AAA,BBB", "01-01-2024,100,10,", "02-01-2024,110,11,", "03-01-2024,99,9.9,20", "04-01-2024,99,12,22", "05-01-2024,110,12,"].join("\n"),
  },
]);

describe("the daily series", () => {
  const orders = [order("2024-01-01", "Buy", "AAA", 10, 10), order("2024-01-03", "Buy", "BBB", 5, 20), order("2024-01-04", "Sell", "AAA", 5, 12)];
  const s = dailySeries(orders, T)!;

  it("values what is held every day, carrying the last price over blanks", () => {
    expect(s.points.map((p) => p.value)).toEqual([100, 110, 99 + 100, 60 + 110, 60 + 110]);
    expect(s.points.map((p) => p.net)).toEqual([100, 100, 200, 140, 140]);
  });

  it("puts the same money into the index on the same days", () => {
    // 100 at 100 = 1 unit; +100 at 99; −60 at 99
    const units = 1 + 100 / 99 - 60 / 99;
    expect(s.points[4]!.nifty).toBeCloseTo(units * 110, 6);
  });

  it("leaves buys and sells out of the return", () => {
    const twr = timeWeighted(s.points);
    expect(twr[1]).toBeCloseTo(1.1, 9);
    // Day 3: 199 with 100 just bought = 99 / 110
    expect(twr[2]).toBeCloseTo(0.99, 9);
  });

  it("finds the largest fall and the recovery", () => {
    const d = drawdownOf(["a", "b", "c", "d", "e"], [1, 1.2, 0.9, 1.0, 1.25])!;
    expect(d.max).toBeCloseTo(-0.25, 9);
    expect([d.peak, d.trough, d.recovered]).toEqual(["b", "c", "e"]);
    expect(d.current).toBe(0);
  });

  it("returns one figure per month", () => {
    const m = monthlyReturns(["2024-01-15", "2024-01-31", "2024-02-29"], [1, 1.1, 1.21]);
    expect(m.get("2024-01")).toBeCloseTo(0.1, 9);
    expect(m.get("2024-02")).toBeCloseTo(0.1, 9);
  });

  it("gives the value on a date (the last trading day before it)", () => {
    expect(valueAt(s.points, "2024-01-03")).toBe(199);
    expect(valueAt(s.points, "2023-12-31")).toBeNull();
  });

  it("shows nothing when no holding has a price column", () => {
    expect(dailySeries([order("2024-01-01", "Buy", "ZZZ", 1, 1)], T)).toBeNull();
  });
});

describe("exit check, buy timing and watch list", () => {
  it("compares each sale with the price now", () => {
    const list = exitChecks([order("2024-01-04", "Sell", "AAA", 5, 10)], (h) => latestPrice(T, h, null), new Set(["AAA"]));
    expect(list[0]!.now).toBe(12);
    expect(list[0]!.impact).toBeCloseTo(10, 9); // 5 units × (12 − 10): worth more now
  });

  it("LTP wins over the last close", () => {
    expect(latestPrice(T, "AAA", 13)).toBe(13);
    expect(latestPrice(T, "AAA", null)).toBe(12);
  });

  it("needs enough history for the 50-day average", () => {
    const b = buyTimings([order("2024-01-05", "Buy", "AAA", 1, 12)], T);
    expect(b[0]!.sma50).toBeNull(); // only 4 closes before it
  });

  it("flags holdings far below cost", () => {
    const w = watchList(T, [{ name: "AAA", avg: 20, ltp: null }], "2024-01-05");
    expect(w[0]!.vsCost).toBeCloseTo(-0.4, 9);
    expect(w[0]!.flags).toContain("belowCost");
  });
});
