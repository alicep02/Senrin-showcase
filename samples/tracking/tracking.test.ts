import { describe, expect, it } from "vitest";
import { bestStreak, describeStreak, describeWeek, doneInWeek, plannedInWeek, scheduledOn, streak, weekScore, checkedDays } from "../tracking";
import type { CheckIn, Habit } from "../types";

// 2027-01-04 is a Monday.
const MON = "2027-01-04";
const Q1 = { start_date: "2027-01-01", end_date: "2027-03-31" };

const habit = (id: string, p: Partial<Habit>): Habit => ({
  id,
  goal_id: "g",
  action_id: null,
  title: id,
  details: "",
  frequency: "daily",
  days: [],
  times_per_week: 7,
  schedule_style: "checklist",
  time: null,
  duration: 15,
  routine_id: null,
  position: 0,
  created_at: "",
  ...p,
});
const ci = (habit_id: string, ...dates: string[]): CheckIn[] => dates.map((date, i) => ({ id: `${habit_id}-${i}`, habit_id, date, created_at: "" }));

const daily = habit("daily", { frequency: "daily" });
const mwf = habit("mwf", { frequency: "custom", days: [1, 3, 5] });
const thrice = habit("thrice", { frequency: "weekly", times_per_week: 3 });

describe("planned check-ins", () => {
  it("plans every day for daily, chosen days for custom, the target for weekly", () => {
    expect(plannedInWeek(daily, new Set(), MON)).toBe(7);
    expect(plannedInWeek(mwf, new Set(), MON)).toBe(3);
    expect(plannedInWeek(thrice, new Set(), MON)).toBe(3);
  });

  it("only counts days inside the habit's quarter", () => {
    // The week of Dec 28, 2026 has 3 days (Jan 1 to 3) inside Quarter 1.
    expect(plannedInWeek(daily, new Set(), "2026-12-28", Q1)).toBe(3);
    expect(plannedInWeek(mwf, new Set(), "2026-12-28", Q1)).toBe(1); // Friday Jan 1
    expect(plannedInWeek(thrice, new Set(), "2026-12-28", Q1)).toBe(3);
    expect(plannedInWeek(thrice, new Set(), "2027-03-29", Q1)).toBe(3); // Mar 29 to 31
  });

  it("knows which days a habit is scheduled", () => {
    expect(scheduledOn(mwf, "2027-01-06")).toBe(true); // Wednesday
    expect(scheduledOn(mwf, "2027-01-07")).toBe(false);
    expect(scheduledOn(thrice, "2027-01-06")).toBe(false);
  });
});

describe("weekly score", () => {
  it("counts check-ins on scheduled days only", () => {
    const checked = checkedDays("mwf", ci("mwf", "2027-01-04", "2027-01-05", "2027-01-06"));
    expect(doneInWeek(mwf, checked, MON)).toBe(2);
  });

  it("caps a weekly habit at its target", () => {
    const checked = checkedDays("thrice", ci("thrice", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"));
    expect(doneInWeek(thrice, checked, MON)).toBe(3);
  });

  it("divides done by planned across habits, each check-in counting the same", () => {
    const checkIns = [...ci("daily", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"), ...ci("mwf", "2027-01-04", "2027-01-06"), ...ci("thrice", "2027-01-05")];
    const s = weekScore([daily, mwf, thrice], checkIns, MON);
    expect(s).toEqual({ done: 8, planned: 13, percent: 62 });
  });

  it("matches the roadmap example of 18 out of 22", () => {
    const a = habit("a", { frequency: "daily" });
    const b = habit("b", { frequency: "daily" });
    const c = habit("c", { frequency: "custom", days: [1, 3, 5] });
    const d = habit("d", { frequency: "weekly", times_per_week: 5 });
    const days = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10"];
    const checkIns = [...ci("a", ...days), ...ci("b", ...days.slice(0, 5)), ...ci("c", "2027-01-04", "2027-01-06", "2027-01-08"), ...ci("d", ...days.slice(0, 3))];
    expect(weekScore([a, b, c, d], checkIns, MON)).toEqual({ done: 18, planned: 22, percent: 82 });
  });

  it("gives no percent when nothing is planned", () => {
    expect(weekScore([], [], MON).percent).toBeNull();
  });
});

describe("habits added partway through", () => {
  // Noon UTC is Feb 10 in every time zone up to UTC+11.
  const added = habit("added", { frequency: "daily", created_at: "2027-02-10T12:00:00.000Z" }); // a Wednesday
  const mondays = ["2027-01-04", "2027-02-08", "2027-02-15"];

  it("leaves the scores of earlier weeks alone", () => {
    const week = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10"];
    expect(weekScore([daily, added], ci("daily", ...week), MON, () => Q1)).toEqual({ done: 7, planned: 7, percent: 100 });
  });

  it("plans only the days left in the week it was added", () => {
    expect(mondays.map((m) => plannedInWeek(added, new Set(), m, Q1))).toEqual([0, 5, 7]);
    expect(mondays.map((m) => plannedInWeek(added, new Set(), m))).toEqual([0, 5, 7]);
    const weekly = { ...added, frequency: "weekly" as const, times_per_week: 6 };
    expect(mondays.map((m) => plannedInWeek(weekly, new Set(), m, Q1))).toEqual([0, 5, 6]);
  });

  it("still starts with the quarter when it was added before it", () => {
    expect(plannedInWeek({ ...added, created_at: "2026-12-22T12:00:00.000Z" }, new Set(), "2026-12-28", Q1)).toBe(3);
  });

  it("counts a check-in from before the added day, as after travelling east", () => {
    const checkIns = ci("added", "2027-02-09", "2027-02-10");
    expect(weekScore([added], checkIns, "2027-02-08", () => Q1)).toMatchObject({ done: 2, planned: 6 });
    expect(streak(added, checkIns, "2027-02-10", Q1).count).toBe(2);
    expect(bestStreak(added, checkIns, "2027-02-10", Q1).count).toBe(2);
  });

  it("keeps its streak from the day it was added", () => {
    const checkIns = ci("added", "2027-02-10", "2027-02-11", "2027-02-12");
    expect(streak(added, checkIns, "2027-02-13", Q1).count).toBe(3);
    expect(bestStreak(added, checkIns, "2027-02-13", Q1).count).toBe(3);
  });
});

describe("streaks", () => {
  it("counts consecutive days for a daily habit, ignoring today until it's done", () => {
    const checkIns = ci("daily", "2027-01-05", "2027-01-06", "2027-01-07");
    expect(streak(daily, checkIns, "2027-01-08")).toEqual({ count: 3, unit: "day" });
    expect(streak(daily, [...checkIns, ...ci("daily", "2027-01-08")], "2027-01-08").count).toBe(4);
  });

  it("breaks on a missed day", () => {
    expect(streak(daily, ci("daily", "2027-01-04", "2027-01-06"), "2027-01-07").count).toBe(1);
  });

  it("skips unscheduled days for a custom habit", () => {
    // Mon, Wed, Fri all done; on Saturday the streak is 3.
    expect(streak(mwf, ci("mwf", "2027-01-04", "2027-01-06", "2027-01-08"), "2027-01-09").count).toBe(3);
  });

  it("counts weeks for a weekly habit, with this week only once its target is met", () => {
    const lastTwoWeeks = ci("thrice", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-11", "2027-01-13", "2027-01-15");
    expect(streak(thrice, lastTwoWeeks, "2027-01-19")).toEqual({ count: 2, unit: "week" });
    const plusThisWeek = [...lastTwoWeeks, ...ci("thrice", "2027-01-18", "2027-01-19", "2027-01-20")];
    expect(streak(thrice, plusThisWeek, "2027-01-20").count).toBe(3);
  });

  it("stops at the start of the quarter", () => {
    const checkIns = ci("daily", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02");
    expect(streak(daily, checkIns, "2027-01-03", Q1).count).toBe(2);
  });

  it("keeps a weekly streak after the quarter is over", () => {
    const lastThreeWeeks = ci("thrice", "2027-03-15", "2027-03-16", "2027-03-17", "2027-03-22", "2027-03-24", "2027-03-26", "2027-03-29", "2027-03-30", "2027-03-31");
    expect(streak(thrice, lastThreeWeeks, "2027-04-20", Q1)).toEqual({ count: 3, unit: "week" });
    // Missing the quarter's last week ends the streak.
    expect(streak(thrice, lastThreeWeeks.slice(0, 6), "2027-04-20", Q1).count).toBe(0);
  });

  it("counts a missed last day of the quarter once it's over", () => {
    expect(streak(daily, ci("daily", "2027-03-29", "2027-03-30", "2027-03-31"), "2027-04-20", Q1).count).toBe(3);
    expect(streak(daily, ci("daily", "2027-03-28", "2027-03-29", "2027-03-30"), "2027-04-20", Q1).count).toBe(0);
    // On the last day itself, it still counts as today.
    expect(streak(daily, ci("daily", "2027-03-28", "2027-03-29", "2027-03-30"), "2027-03-31", Q1).count).toBe(3);
  });

  it("reads well", () => {
    expect(describeStreak({ count: 0, unit: "day" })).toBe("No streak yet");
    expect(describeStreak({ count: 1, unit: "week" })).toBe("1 week");
    expect(describeStreak({ count: 5, unit: "day" })).toBe("5 days");
  });
});

describe("best streak and this week", () => {
  it("keeps the best streak after a missed day", () => {
    const checkIns = ci("daily", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-08");
    expect(streak(daily, checkIns, "2027-01-08").count).toBe(1);
    expect(bestStreak(daily, checkIns, "2027-01-08")).toEqual({ count: 3, unit: "day" });
    // Two days off: the current streak is gone, the best isn't.
    expect(streak(daily, checkIns, "2027-01-11").count).toBe(0);
    expect(bestStreak(daily, checkIns, "2027-01-11").count).toBe(3);
  });

  it("skips days a custom habit isn't scheduled", () => {
    expect(bestStreak(mwf, ci("mwf", "2027-01-04", "2027-01-06", "2027-01-08", "2027-01-13"), "2027-01-14").count).toBe(3);
  });

  it("counts weeks for weekly habits, and doesn't count the unfinished one", () => {
    const twoWeeks = ci("thrice", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-11", "2027-01-12", "2027-01-13", "2027-01-25");
    expect(bestStreak(thrice, twoWeeks, "2027-01-26")).toEqual({ count: 2, unit: "week" });
  });

  it("only counts check-ins inside the quarter", () => {
    expect(bestStreak(daily, ci("daily", "2026-12-30", "2026-12-31", "2027-01-01"), "2027-01-02", Q1).count).toBe(1);
    expect(bestStreak(daily, [], "2027-01-02", Q1)).toEqual({ count: 0, unit: "day" });
  });

  it("describes this week, counting only days in the quarter", () => {
    expect(describeWeek(daily, ci("daily", "2027-01-04", "2027-01-05"), "2027-01-07")).toBe("2 of 7 days this week");
    expect(describeWeek(thrice, ci("thrice", "2027-01-04"), "2027-01-07")).toBe("1 of 3 days this week");
    expect(describeWeek(daily, [], "2027-01-01", Q1)).toBe("0 of 3 days this week");
    expect(describeWeek(daily, [], "2027-04-20", Q1)).toBeNull();
  });
});
