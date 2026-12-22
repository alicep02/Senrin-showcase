import { addDays, mondayOf, toKey, weekday } from "./dates";
import type { CheckIn, Habit, Quarter } from "./types";

/**
 * Scoring and streak rules.
 *
 * - A daily habit is planned every day; a custom habit on its chosen weekdays.
 * - A weekly habit is planned `times_per_week` times, on any days of the week.
 * - A habit only counts during its goal's quarter, and from the day it was
 *   added, so a new habit doesn't lower the scores of earlier weeks.
 * - The weekly score is check-ins done divided by check-ins planned that week
 *   (Monday to Sunday). Every check-in counts the same, daily or weekly.
 * - Streaks count days for daily and custom habits (scheduled days only) and
 *   weeks for weekly habits. Today, or this week, only adds to a streak once
 *   it's done; until then it doesn't break it either.
 * - A missed day ends the current streak, but the best streak and this week's
 *   days stay on show beside it, so one miss never wipes the slate clean.
 * - Known limitation: only a habit's current schedule is saved, so changing it
 *   (say, from Mon/Wed/Fri to daily) rescores its earlier weeks and streaks
 *   against the new one. Fixing that needs a saved history of schedules.
 */

export interface Range {
  start_date: string;
  end_date: string;
}

type Schedule = Pick<Habit, "id" | "frequency" | "days" | "times_per_week" | "created_at">;

const inRange = (day: string, range?: Range | null) => !range || (day >= range.start_date && day <= range.end_date);

/**
 * The dates a habit counts in: its quarter, from the day it was added if that's later.
 * A check-in before that day moves the start back to it: the day added is read in the
 * current time zone, so after travelling east it can land past the first check-in.
 */
export function countedRange(h: Pick<Habit, "created_at">, checked: Set<string>, range?: Range | null): Range | null {
  const added = new Date(h.created_at);
  if (Number.isNaN(added.getTime())) return range ?? null;
  const day = [toKey(added), ...checked].sort()[0];
  if (!range) return { start_date: day, end_date: "9999-12-31" };
  return day > range.start_date ? { ...range, start_date: day } : range;
}

const weekDays = (monday: string) => Array.from({ length: 7 }, (_, i) => addDays(monday, i));

/** True when a daily or custom habit is scheduled for this day. Weekly habits aren't tied to a day. */
export function scheduledOn(h: Pick<Habit, "frequency" | "days">, day: string): boolean {
  if (h.frequency === "daily") return true;
  if (h.frequency === "custom") return h.days.includes(weekday(day));
  return false;
}

/** Days this habit has a check-in, as a set of YYYY-MM-DD. */
export function checkedDays(habitId: string, checkIns: CheckIn[]): Set<string> {
  return new Set(checkIns.filter((c) => c.habit_id === habitId).map((c) => c.date));
}

/** Check-ins planned in the week that starts on `monday`. */
export function plannedInWeek(h: Schedule, checked: Set<string>, monday: string, range?: Range | null): number {
  const counted = countedRange(h, checked, range);
  const days = weekDays(monday).filter((d) => inRange(d, counted));
  if (h.frequency === "weekly") return Math.min(h.times_per_week, days.length);
  return days.filter((d) => scheduledOn(h, d)).length;
}

/** Check-ins that count toward that week: on scheduled days, or up to the weekly target. */
export function doneInWeek(h: Schedule, checked: Set<string>, monday: string, range?: Range | null): number {
  const counted = countedRange(h, checked, range);
  const days = weekDays(monday).filter((d) => inRange(d, counted) && checked.has(d));
  if (h.frequency === "weekly") return Math.min(days.length, plannedInWeek(h, checked, monday, range));
  return days.filter((d) => scheduledOn(h, d)).length;
}

export interface Score {
  done: number;
  planned: number;
  /** 0 to 100, or null when nothing was planned. */
  percent: number | null;
}

/** This week's score for a set of habits. `rangeOf` gives each habit's quarter dates. */
export function weekScore(habits: Schedule[], checkIns: CheckIn[], monday: string, rangeOf: (h: Schedule) => Range | null | undefined = () => null): Score {
  let done = 0;
  let planned = 0;
  for (const h of habits) {
    const range = rangeOf(h);
    const checked = checkedDays(h.id, checkIns);
    planned += plannedInWeek(h, checked, monday, range);
    done += doneInWeek(h, checked, monday, range);
  }
  return { done, planned, percent: planned ? Math.round((done / planned) * 100) : null };
}

export interface Streak {
  count: number;
  unit: "day" | "week";
}

/** The current streak for one habit, as of `today`. */
export function streak(h: Schedule, checkIns: CheckIn[], today: string, range?: Range | null): Streak {
  const checked = checkedDays(h.id, checkIns);
  const start = countedRange(h, checked, range)?.start_date ?? "0000-01-01";

  // Once the quarter is over, its last day is the reference point, and that day
  // (or week) is finished: missing it breaks the streak instead of being skipped.
  const over = !!range && today > range.end_date;
  const ref = over ? range!.end_date : today;

  if (h.frequency === "weekly") {
    let monday = mondayOf(ref);
    let count = 0;
    // This week counts once its target is met; otherwise start from last week.
    const thisWeek = plannedInWeek(h, checked, monday, range);
    if (thisWeek && doneInWeek(h, checked, monday, range) >= thisWeek) count++;
    else if (thisWeek && over) return { count: 0, unit: "week" };
    for (let i = 0; i < 60; i++) {
      monday = addDays(monday, -7);
      if (addDays(monday, 6) < start) break;
      const planned = plannedInWeek(h, checked, monday, range);
      if (!planned || doneInWeek(h, checked, monday, range) < planned) break;
      count++;
    }
    return { count, unit: "week" };
  }

  let day = ref;
  let count = 0;
  // Today counts once it's checked; otherwise start from yesterday.
  if (!over && scheduledOn(h, day) && !checked.has(day)) day = addDays(day, -1);
  for (let i = 0; i < 400 && day >= start; i++, day = addDays(day, -1)) {
    if (!scheduledOn(h, day)) continue;
    if (!checked.has(day)) break;
    count++;
  }
  return { count, unit: "day" };
}

/** The longest streak one habit has had, up to `today`. Never shorter than the current one. */
export function bestStreak(h: Schedule, checkIns: CheckIn[], today: string, range?: Range | null): Streak {
  const checked = checkedDays(h.id, checkIns);
  const unit = h.frequency === "weekly" ? "week" : "day";
  const counted = countedRange(h, checked, range);
  const first = [...checked].filter((d) => inRange(d, counted)).sort()[0];
  const end = range && today > range.end_date ? range.end_date : today;
  let best = streak(h, checkIns, today, range).count;
  if (!first) return { count: best, unit };

  let run = 0;
  const count = (done: boolean) => {
    run = done ? run + 1 : 0;
    best = Math.max(best, run);
  };
  if (unit === "week") {
    for (let monday = mondayOf(first); monday <= end; monday = addDays(monday, 7)) count(doneInWeek(h, checked, monday, range) >= plannedInWeek(h, checked, monday, range));
  } else {
    for (let day = first; day <= end; day = addDays(day, 1)) if (scheduledOn(h, day)) count(checked.has(day));
  }
  return { count: best, unit };
}

/** "5 of 7 days this week", or null when nothing is planned this week. */
export function describeWeek(h: Schedule, checkIns: CheckIn[], today: string, range?: Range | null): string | null {
  const { done, planned } = weekScore([h], checkIns, mondayOf(today), () => range);
  return planned ? `${done} of ${planned} ${planned === 1 ? "day" : "days"} this week` : null;
}

/** "5 days", "1 week", "No streak yet". */
export function describeStreak(s: Streak): string {
  if (!s.count) return "No streak yet";
  return `${s.count} ${s.unit}${s.count === 1 ? "" : "s"}`;
}

/** The quarter dates a habit counts in, found through its goal. */
export function habitRange(habit: Pick<Habit, "goal_id">, goals: { id: string; quarter_id: string }[], quarters: Quarter[]): Range | null {
  const goal = goals.find((g) => g.id === habit.goal_id);
  return quarters.find((q) => q.id === goal?.quarter_id) ?? null;
}
