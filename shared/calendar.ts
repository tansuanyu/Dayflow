import { addDays, isCompletedOutcome, type OccurrenceOutcome } from "./model";

export type OfficialDay = { type: "work" | "rest"; label: "班" | "休" };

export type CalendarDayInfo = {
  lunarLabel: string;
  lunarMonth: string;
  lunarDay: number;
  festival: string | null;
  solarTerm: string | null;
  emphasized: boolean;
};

export type CalendarRecurringProgress = {
  total: number;
  completed: number;
  skipped: number;
  rate: number;
  visible: boolean;
};

export function calendarRecurringProgress(outcomes: OccurrenceOutcome[]): CalendarRecurringProgress {
  const completed = outcomes.filter(isCompletedOutcome).length;
  const skipped = outcomes.filter((outcome) => outcome === "skipped").length;
  return {
    total: outcomes.length,
    completed,
    skipped,
    rate: outcomes.length ? Math.round(completed / outcomes.length * 100) : 0,
    visible: outcomes.length > 0 && completed + skipped > 0,
  };
}

const lunarFormatter = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", {
  timeZone: "UTC",
  month: "long",
  day: "numeric",
});

const lunarDayNames = [
  "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
  "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
  "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十",
];

const lunarFestivals = new Map([
  ["正月-1", "春节"],
  ["正月-15", "元宵"],
  ["五月-5", "端午"],
  ["七月-7", "七夕"],
  ["八月-15", "中秋"],
  ["九月-9", "重阳"],
  ["腊月-8", "腊八"],
  ["十二月-8", "腊八"],
]);

const solarFestivals = new Map([
  ["01-01", "元旦"],
  ["05-01", "劳动节"],
  ["10-01", "国庆节"],
]);

const solarTermNames = [
  "小寒", "大寒", "立春", "雨水", "惊蛰", "春分", "清明", "谷雨", "立夏", "小满", "芒种", "夏至",
  "小暑", "大暑", "立秋", "处暑", "白露", "秋分", "寒露", "霜降", "立冬", "小雪", "大雪", "冬至",
];

const solarTermMinutes = [
  0, 21208, 42467, 63836, 85337, 107014, 128867, 150921, 173149, 195551, 218072, 240693,
  263343, 285989, 308563, 331033, 353350, 375494, 397447, 419210, 440795, 462224, 483532, 504758,
];

function lunarParts(date: string): { month: string; day: number } {
  const parts = lunarFormatter.formatToParts(new Date(`${date}T00:00:00Z`));
  const month = parts.find((part) => part.type === "month")?.value || "";
  const day = Number(parts.find((part) => part.type === "day")?.value || 0);
  return { month, day };
}

function solarTermFor(date: string): string | null {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  if (year < 1900 || year > 2100) return null;
  for (const index of [(month - 1) * 2, (month - 1) * 2 + 1]) {
    const timestamp = Date.UTC(1900, 0, 6, 2, 5) + 31_556_925_974.7 * (year - 1900) + solarTermMinutes[index] * 60_000;
    if (new Date(timestamp).getUTCDate() === day) return solarTermNames[index];
  }
  return null;
}

export function calendarDayInfo(date: string): CalendarDayInfo {
  const lunar = lunarParts(date);
  const nextLunar = lunarParts(addDays(date, 1));
  const isLeapMonth = lunar.month.startsWith("闰");
  const lunarFestival = !isLeapMonth ? lunarFestivals.get(`${lunar.month}-${lunar.day}`) || null : null;
  const isNewYearsEve = nextLunar.month === "正月" && nextLunar.day === 1;
  const festival = solarFestivals.get(date.slice(5)) || lunarFestival || (isNewYearsEve ? "除夕" : null);
  const solarTerm = solarTermFor(date);
  return {
    lunarLabel: festival || solarTerm || (lunar.day === 1 ? lunar.month : lunarDayNames[lunar.day - 1] || `${lunar.day}`),
    lunarMonth: lunar.month,
    lunarDay: lunar.day,
    festival,
    solarTerm,
    emphasized: Boolean(festival || solarTerm),
  };
}

function datesBetween(start: string, end: string): string[] {
  const dates: string[] = [];
  for (let date = start; date <= end; date = addDays(date, 1)) dates.push(date);
  return dates;
}

// 国务院办公厅年度节假日通知。只录入已经正式公布的年份，避免推测未来安排。
// 2025: https://www.gov.cn/zhengce/zhengceku/202411/content_6986383.htm
// 2026: https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm
// 2027: https://www.gov.cn/zhengce/content/202611/content_7085101.htm
const officialRestDates = new Set([
  "2025-01-01",
  ...datesBetween("2025-01-28", "2025-02-04"),
  ...datesBetween("2025-04-04", "2025-04-06"),
  ...datesBetween("2025-05-01", "2025-05-05"),
  ...datesBetween("2025-05-31", "2025-06-02"),
  ...datesBetween("2025-10-01", "2025-10-08"),
  ...datesBetween("2026-01-01", "2026-01-03"),
  ...datesBetween("2026-02-15", "2026-02-23"),
  ...datesBetween("2026-04-04", "2026-04-06"),
  ...datesBetween("2026-05-01", "2026-05-05"),
  ...datesBetween("2026-06-19", "2026-06-21"),
  ...datesBetween("2026-09-25", "2026-09-27"),
  ...datesBetween("2026-10-01", "2026-10-07"),
  ...datesBetween("2027-01-01", "2027-01-03"),
  ...datesBetween("2027-02-05", "2027-02-13"),
  ...datesBetween("2027-04-03", "2027-04-05"),
  ...datesBetween("2027-05-01", "2027-05-05"),
  "2027-06-09",
  "2027-09-15",
  ...datesBetween("2027-10-01", "2027-10-07"),
]);

const officialWorkDates = new Set([
  "2025-01-26", "2025-02-08", "2025-04-27", "2025-09-28", "2025-10-11",
  "2026-01-04", "2026-02-14", "2026-02-28", "2026-05-09", "2026-09-20", "2026-10-10",
  "2027-01-31", "2027-02-14", "2027-05-08", "2027-09-26", "2027-10-09",
]);

export function officialDayFor(date: string): OfficialDay | null {
  if (officialWorkDates.has(date)) return { type: "work", label: "班" };
  if (officialRestDates.has(date)) return { type: "rest", label: "休" };
  return null;
}
