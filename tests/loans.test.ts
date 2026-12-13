import { describe, expect, it } from "vitest";
import { monthIndex } from "../src/insights";
import { computeLoans, keywordRe, loanNetWorthEntries, parseLoans } from "../src/loans";
import { netWorthMonths } from "../src/networth";
import type { SheetMatrix, Transaction } from "../src/types";
import { rec } from "./helpers/records";

const m = (iso: string) => monthIndex(iso + "-01");
const pay = (date: string, amount: number, particular: string, category = "Property1"): Transaction => rec(date, amount, category, "Bank", { Particular: particular });

const LOANS: SheetMatrix = {
  name: "Loans",
  grid: [
    ["Asset", "Loan", "Keyword", "Expense category", "Type", "Principal", "Rate %", "Tenure (months)", "EMI"],
    ["Property1", "Personal loan", "PL", "Property1", "Bank", "13,44,000", 9.4, 36, "43,000"],
    ["Property1", "Family loan", "ABS", "Property1", "Custom", "24,81,000", 7.5, 82, 43000],
  ],
};
const PROPERTY: SheetMatrix = {
  name: "Property",
  grid: [
    ["Asset", "Expense category", "Price", "Stamp duty & registration", "Other costs", "My share %", "Down payment", "Bought on"],
    ["Property1", "Property1", 8800000, 700000, "", 50, 1000000, "20-05-2024"],
  ],
};

function expense(): Transaction[] {
  const rows: Transaction[] = [];
  for (let i = 0; i < 11; i++) {
    const d = new Date(Date.UTC(2024, 6 + i, 5)).toISOString().slice(0, 10);
    rows.push(pay(d, 43000, "PL EMI"));
    rows.push(pay(d, 5000, "Shared maintenance"));
  }
  rows.push(pay("2025-04-10", 100000, "ABS lumpsum"));
  rows.push(pay("2025-06-05", 975000, "PL closure"));
  rows.push(pay("2026-09-12", 200000, "abs lump sum"));
  rows.push(pay("2026-10-01", 999, "PLOT survey")); // not the word PL
  rows.push(pay("2026-10-02", 1500, "PL statement fee", "Bank charges")); // other category
  return rows;
}

describe("parseLoans", () => {
  it("reads the Loans and Property sheets by their headings", () => {
    const d = parseLoans([LOANS, PROPERTY])!;
    expect(d.sheetNames).toEqual(["Loans", "Property"]);
    expect(d.loans).toHaveLength(2);
    expect(d.loans[0]).toMatchObject({ loan: "Personal loan", keyword: "PL", bank: true, principal: 1344000, rate: 9.4, tenure: 36, emi: 43000 });
    expect(d.loans[1]).toMatchObject({ loan: "Family loan", bank: false, type: "Custom", tenure: 82 });
    expect(d.properties[0]).toMatchObject({ asset: "Property1", price: 8800000, stampDuty: 700000, share: 0.5, downPayment: 1000000, boughtOn: "2024-05-20" });
  });

  it("returns null without those sheets and skips rows without Loan, Keyword or EMI", () => {
    expect(parseLoans([{ name: "Expense", grid: [["Date", "Amount"]] }])).toBeNull();
    const d = parseLoans([{ name: "Loans", grid: [["Loan", "Keyword", "EMI"], ["A", "", 100], ["B", "b", 100], [], ["C", "c", ""]] }])!;
    expect(d.loans.map((l) => l.loan)).toEqual(["B"]);
    expect(d.skipped).toBe(2);
  });

  it("reads 9.4%, 0.094 and 50% the same way", () => {
    const d = parseLoans([{ name: "Loans", grid: [["Loan", "Keyword", "Type", "Rate %", "EMI"], ["A", "a", "Bank", "9.4%", 1], ["B", "b", "Bank", 0.094, 1]] }])!;
    expect(d.loans.map((l) => l.rate)).toEqual([9.4, 9.4]);
  });
});

describe("keywordRe", () => {
  it("matches whole words in any letter case", () => {
    const re = keywordRe("PL");
    expect(re.test("PL EMI")).toBe(true);
    expect(re.test("emi-pl")).toBe(true);
    expect(re.test("PLOT")).toBe(false);
    expect(re.test("APPLE")).toBe(false);
  });
});

describe("computeLoans", () => {
  const data = parseLoans([LOANS, PROPERTY])!;
  const s = computeLoans(data, expense(), "2026-12-05");
  const [pl, abs] = s.loans;

  it("routes Expense rows by keyword and lists the untagged ones", () => {
    expect(pl!.payments).toHaveLength(12);
    expect(abs!.payments).toHaveLength(2);
    expect(s.untagged.map((p) => p.particular)).toContain("PLOT survey");
    expect(s.untagged.filter((p) => p.particular === "Shared maintenance")).toHaveLength(11);
    // Another category is not looked at
    expect(s.untagged.some((p) => p.particular === "PL statement fee")).toBe(false);
  });

  it("replays the bank loan and finds when it closed", () => {
    expect(pl!.start).toBe(m("2024-07"));
    expect(pl!.closed).toBe(m("2025-06"));
    expect(pl!.plannedEnd).toBe(m("2027-06"));
    expect(pl!.paid).toBe(11 * 43000 + 975000);
    expect(pl!.total).toBe(43000 * 36);
    expect(pl!.saved).toBe(43000 * 36 - (11 * 43000 + 975000));
    expect(pl!.toClear).toBe(0);
    expect(pl!.closingPayment).toBe(975000);
  });

  it("counts the fixed loan down with no interest; lump sums move the end", () => {
    expect(abs!.total).toBe(43000 * 82);
    expect(abs!.paid).toBe(300000);
    expect(abs!.left).toBe(43000 * 82 - 300000);
    // Monthly from when the bank loan was due to end
    expect(abs!.start).toBe(m("2027-07"));
    expect(abs!.plannedEnd).toBe(m("2027-07") + 81);
    expect(abs!.end).toBe(m("2027-07") + Math.ceil((43000 * 82 - 300000) / 43000) - 1);
    expect(abs!.next).toEqual({ m: m("2027-07"), amount: 43000 });
    expect(abs!.lumpSums).toHaveLength(2);
    expect(abs!.missed).toEqual([]);
  });

  it("gives Net worth the property share and the loan debts", () => {
    const entries = loanNetWorthEntries(s, "INR");
    const months = netWorthMonths({ entries, today: "2026-12-05" });
    const last = months[months.length - 1]!;
    expect(last.other).toBe(4400000);
    expect(last.debt).toBe(43000 * 82 - 300000);
    // Before the bank loan's first payment, it is owed in full
    const may24 = months.find((x) => x.m === m("2024-05"))!;
    expect(may24.debt).toBe(1344000 + 43000 * 82);
  });

  it("flags months without a payment once an open bank loan has started", () => {
    const rows = [pay("2026-08-05", 43000, "PL"), pay("2026-10-05", 43000, "PL")];
    const r = computeLoans(parseLoans([LOANS])!, rows, "2026-12-05").loans[0]!;
    expect(r.closed).toBeNull();
    expect(r.missed).toEqual([m("2026-09"), m("2026-11")]);
    expect(r.toClear).toBeGreaterThan(1344000 - 86000);
    expect(r.next).toEqual({ m: m("2026-12"), amount: 43000 });
  });
});

describe("bank loans closed the way the bank calculates", () => {
  const LOAN: SheetMatrix = {
    name: "Loans",
    grid: [
      ["Loan", "Keyword", "Expense category", "Type", "Principal", "Rate %", "Tenure (months)", "EMI"],
      ["Gold loan", "PL", "Property1", "Bank", 1344000, 9.4, 36, 43000],
    ],
  };
  const emis = (n: number) => Array.from({ length: n }, (_, i) => pay(new Date(Date.UTC(2024, 6 + i, 5)).toISOString().slice(0, 10), 43000, "PL EMI"));

  it("closes a loan paid off over two months mid-month, with no closure word", () => {
    // 10 EMIs, then most of it on 20 May and the rest on 10 June
    const rows = [...emis(10), pay("2025-05-20", 780000, "PL"), pay("2025-06-10", 240000, "PL")];
    const r = computeLoans(parseLoans([LOAN])!, rows, "2026-12-13").loans[0]!;
    expect(r.closed).toBe(m("2025-06"));
    expect(r.toClear).toBe(0);
    expect(Math.abs(r.closingDiff!)).toBeLessThan(6720);
    expect(r.saved).toBe(43000 * 36 - r.paid);
  });

  it("counts a fee paid above the closing amount as charges", () => {
    const rows = [...emis(11), pay("2025-06-05", 980000, "PL"), pay("2025-06-06", 15000, "PL fee")];
    const r = computeLoans(parseLoans([LOAN])!, rows, "2026-12-13").loans[0]!;
    expect(r.closed).toBe(m("2025-06"));
    expect(r.closingDiff!).toBeGreaterThan(14000);
  });

  it("keeps a loan open when far too little was paid", () => {
    const rows = [...emis(11), pay("2025-06-05", 900000, "PL")];
    const r = computeLoans(parseLoans([LOAN])!, rows, "2026-12-13").loans[0]!;
    expect(r.closed).toBeNull();
    expect(r.toClear).toBeGreaterThan(70000);
  });
});
