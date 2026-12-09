import assert from "node:assert/strict";
import test from "node:test";
import { calendarDayInfo, calendarRecurringProgress, officialDayFor } from "../shared/calendar";

test("calendar recurring progress keeps an empty track when all outcomes are skipped", () => {
  assert.deepEqual(calendarRecurringProgress(["skipped", "skipped", "skipped"]), {
    total: 3,
    completed: 0,
    skipped: 3,
    rate: 0,
    visible: true,
  });
  assert.equal(calendarRecurringProgress([null, null]).visible, false);
  assert.deepEqual(calendarRecurringProgress(["completed", "overcompleted", "skipped"]), {
    total: 3,
    completed: 2,
    skipped: 1,
    rate: 67,
    visible: true,
  });
});

test("农历节日优先于普通农历日期显示", () => {
  assert.equal(calendarDayInfo("2026-02-17").lunarLabel, "春节");
  assert.equal(calendarDayInfo("2026-09-25").lunarLabel, "中秋");
  assert.equal(calendarDayInfo("2026-02-19").lunarLabel, "初三");
});

test("节气会高亮并覆盖普通农历日期", () => {
  const info = calendarDayInfo("2026-04-05");
  assert.equal(info.solarTerm, "清明");
  assert.equal(info.lunarLabel, "清明");
  assert.equal(info.emphasized, true);
});

test("法定放假与调休上班使用已公布年度安排", () => {
  assert.deepEqual(officialDayFor("2026-02-17"), { type: "rest", label: "休" });
  assert.deepEqual(officialDayFor("2026-01-04"), { type: "work", label: "班" });
  assert.deepEqual(officialDayFor("2027-01-01"), { type: "rest", label: "休" });
  assert.deepEqual(officialDayFor("2027-02-06"), { type: "rest", label: "休" });
  assert.deepEqual(officialDayFor("2027-01-31"), { type: "work", label: "班" });
  assert.deepEqual(officialDayFor("2027-05-08"), { type: "work", label: "班" });
  assert.deepEqual(officialDayFor("2027-09-26"), { type: "work", label: "班" });
  assert.deepEqual(officialDayFor("2027-10-09"), { type: "work", label: "班" });
  assert.equal(officialDayFor("2027-03-01"), null);
});
