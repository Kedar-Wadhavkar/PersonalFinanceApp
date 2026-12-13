import { describe, expect, it } from "vitest";
import { addMonths, computeInsurance, findTables, frequencyMonths, parseInsurance } from "../src/insurance";
import type { SheetMatrix, Transaction } from "../src/types";
import { rec } from "./helpers/records";

const pay = (date: string, amount: number, particular: string, category = "Term Insurance"): Transaction => rec(date, amount, category, "Bank", { Particular: particular });

// The layout Kedar uses: Policies at A1, two empty columns, Riders on the same row
const SHEET: SheetMatrix = {
  name: "Insurance",
  grid: [
    [
      "Policy", "Insurer", "Type", "Keyword", "Expense category", "Sum assured", "Premium", "Frequency", "Start", "Premium years", "Cover years",
      "", "",
      "Policy", "Rider", "Cover", "Cover years",
    ],
    ["Click2 Protect Super", "HDFC Life", "Term", "Term Insurance", "Term Insurance", "2,00,00,000", "25,346", "Yearly", "05-05-2025", 35, 40, "", "", "Click2 Protect Super", "Accidental disability", "50,00,000", 40],
    ["Family health", "Insurer B", "Health", "HEALTH", "Health", 1000000, 23400, "Yearly", "20-01-2025", "", ""],
    ["", "", "", "", "", "", "", "", "", "", "", "", "", "Someone else", "Critical illness", 100000, ""],
  ],
};

describe("findTables", () => {
  it("finds two tables side by side on the same heading row", () => {
    expect(findTables(SHEET.grid, ["policy", "sumassured"])).toHaveLength(1);
    const riders = findTables(SHEET.grid, ["policy", "rider", "cover"]);
    expect(riders).toHaveLength(1);
    expect(riders[0]!.cols.policy).toBe(13);
  });
});

describe("parseInsurance", () => {
  const d = parseInsurance([SHEET])!;
  it("reads policies and links riders to them by name", () => {
    expect(d.policies).toHaveLength(2);
    const t = d.policies[0]!;
    expect(t).toMatchObject({ policy: "Click2 Protect Super", sumAssured: 20000000, premium: 25346, every: 12, start: "2025-05-05", premiumYears: 35, coverYears: 40 });
    expect(t.riders).toEqual([{ policy: "Click2 Protect Super", rider: "Accidental disability", cover: 5000000, coverYears: 40 }]);
    expect(d.policies[1]!.riders).toEqual([]);
    expect(d.orphanRiders.map((r) => r.rider)).toEqual(["Critical illness"]);
  });

  it("returns null without the tables", () => {
    expect(parseInsurance([{ name: "Expense", grid: [["Date", "Amount"]] }])).toBeNull();
  });

  it("reads the frequency", () => {
    expect(["Yearly", "Annual", "Half-yearly", "Quarterly", "Monthly", ""].map(frequencyMonths)).toEqual([12, 12, 6, 3, 1, 12]);
  });
});

describe("addMonths", () => {
  it("keeps the day, or the month's last day", () => {
    expect(addMonths("2025-05-05", 12)).toBe("2026-05-05");
    expect(addMonths("2025-01-31", 1)).toBe("2025-02-28");
    expect(addMonths("2025-05-05", -12)).toBe("2024-05-05");
  });
});

describe("computeInsurance", () => {
  const d = parseInsurance([SHEET])!;
  const expense = [
    pay("2025-05-05", 25346, "Term Insurance premium"),
    pay("2026-05-06", 25346, "term insurance 2026"),
    pay("2026-06-01", 150, "courier"),
    pay("2025-01-20", 21700, "HEALTH renewal", "Health"),
    pay("2026-01-20", 23400, "HEALTH renewal", "Health"),
  ];
  const s = computeInsurance(d, expense, "2026-12-13");
  const [term, health] = s.policies;

  it("counts premiums paid against the plan and finds the dates", () => {
    expect(term!.payments).toHaveLength(2);
    expect(term!.planned).toBe(35);
    expect(term!.dueSoFar).toBe(2);
    expect(term!.missing).toBe(0);
    expect(term!.next).toBe("2027-05-05");
    expect(term!.lastPremium).toBe("2059-05-05");
    expect(term!.coverEnd).toBe("2065-05-05");
    expect(term!.timeLeft).toBeGreaterThan(0.95);
    expect(term!.timeLeft).toBeLessThan(0.97);
    expect(term!.active).toBe(true);
  });

  it("treats a policy without premium and cover years as renewed every year", () => {
    expect(health!.renewable).toBe(true);
    expect(health!.next).toBe("2027-01-20");
    expect(health!.coverEnd).toBe("2027-01-20");
    expect(health!.change).toEqual({ from: 21700, to: 23400 });
  });

  it("lists rows of the insurance categories without a keyword", () => {
    expect(s.untagged.map((p) => p.particular)).toEqual(["courier"]);
  });

  it("flags premiums that are due but not in Expense", () => {
    const r = computeInsurance(d, [pay("2025-05-05", 25346, "Term Insurance")], "2026-12-13").policies[0]!;
    expect(r.missing).toBe(1);
  });
});

describe("a health policy renewed every year", () => {
  const d = parseInsurance([SHEET])!;
  const paid = [pay("2025-01-20", 21700, "HEALTH renewal", "Health"), pay("2026-01-20", 23400, "HEALTH renewal", "Health")];
  const health = (today: string, rows = paid) => computeInsurance(d, rows, today).policies[1]!;

  it("is covered until the end of the last paid year", () => {
    const h = health("2026-12-13");
    expect(h.active).toBe(true);
    expect(h.coverEnd).toBe("2027-01-20");
    expect(h.next).toBe("2027-01-20");
  });

  it("is overdue for 30 days after an unpaid renewal, then expired", () => {
    const o = health("2027-02-05");
    expect(o.active).toBe(true);
    expect(o.overdue).toBe(true);
    const e = health("2027-03-15");
    expect(e.active).toBe(false);
    expect(e.next).toBeNull();
    expect(e.coverEnd).toBe("2027-01-20");
  });

  it("stays covered once the renewal is paid", () => {
    const h = health("2027-03-15", [...paid, pay("2027-01-22", 25000, "HEALTH renewal", "Health")]);
    expect(h.active).toBe(true);
    expect(h.next).toBe("2028-01-20");
  });
});
