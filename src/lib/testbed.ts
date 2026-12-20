import { POLICY, TZ, fmtTime } from "./policy";
import type { TestbedStatus } from "./types";

/**
 * 테스트베드실 신청 규칙. supabase/migrations/0039_testbed_booking.sql 의 request_testbed 와 짝을 이룬다.
 * 여기 값은 화면 안내와 선택 제한용이고, 최종 판정은 DB가 한다.
 */
export const TESTBED = {
  openHour: POLICY.displayOpenHour, // 08시 — 좌석과 같은 운영 시간(DB policy.open_time)
  closeHour: POLICY.displayCloseHour, // 20시 — DB policy.close_time
  bookAheadDays: 30, // DB policy.testbed_book_ahead()
  purposeMax: 200,
} as const;

/** 화면 표시 상태: DB 상태 + '기간 지남'(승인되지 않은 채 시작 시간이 지난 대기 신청) */
export type TestbedDisplayStatus = TestbedStatus | "expired";

// 배지 글자는 배지 바탕 위에서 4.5:1 이상(신청자 화면과 관리자 카드가 함께 쓴다).
export const STATUS_META: Record<TestbedDisplayStatus, { label: string; cls: string }> = {
  pending: { label: "승인 대기", cls: "bg-amber-100 text-amber-800" },
  approved: { label: "승인", cls: "bg-emerald-700 text-white" },
  rejected: { label: "반려", cls: "bg-rose-100 text-rose-700" },
  cancelled: { label: "취소됨", cls: "bg-neutral-100 text-neutral-600" },
  expired: { label: "기간 지남", cls: "bg-neutral-100 text-neutral-600" },
};

export function displayStatus(status: TestbedStatus, start: Date, now: Date): TestbedDisplayStatus {
  return status === "pending" && start <= now ? "expired" : status;
}

export const pad2 = (n: number) => String(n).padStart(2, "0");

const ymdFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const weekdayFmt = new Intl.DateTimeFormat("ko-KR", { timeZone: TZ, weekday: "short" });
const stampFmt = new Intl.DateTimeFormat("ko-KR", {
  timeZone: TZ,
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** 한국 시각 기준 날짜 "YYYY-MM-DD". 브라우저 시간대와 무관하다. */
export function kstYmd(d: Date): string {
  return ymdFmt.format(d);
}

/** 한국 시각으로 그 날짜·시 정각의 실제 시각 */
export function hourStart(ymd: string, hour: number): Date {
  return new Date(`${ymd}T${pad2(hour)}:00:00+09:00`);
}

export function addDaysYmd(ymd: string, n: number): string {
  const d = new Date(`${ymd}T12:00:00+09:00`);
  d.setUTCDate(d.getUTCDate() + n);
  return kstYmd(d);
}

/** "12월 20일 (토)" */
export function fmtYmd(ymd: string): string {
  const [, m, d] = ymd.split("-").map(Number);
  return `${m}월 ${d}일 (${weekdayFmt.format(new Date(`${ymd}T12:00:00+09:00`))})`;
}

/** "12월 20일 (토) 14:00~17:00" */
export function fmtSpan(start: Date, end: Date): string {
  return `${fmtYmd(kstYmd(start))} ${fmtTime(start)}~${fmtTime(end)}`;
}

/** 신청 시각 같은 짧은 표기 */
export function fmtStamp(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : stampFmt.format(d);
}

/** 그 달(한국 시각)의 달력 칸. 일요일부터 시작하고 앞뒤 빈칸은 null. */
export function monthCells(y: number, m: number): (string | null)[] {
  const first = new Date(`${y}-${pad2(m)}-01T12:00:00+09:00`);
  const lead = first.getUTCDay(); // 한국 정오 = UTC 03시라 요일이 같다
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d++) cells.push(`${y}-${pad2(m)}-${pad2(d)}`);
  while (cells.length % 7) cells.push(null);
  return cells;
}

export function shiftMonth(y: number, m: number, delta: number): { y: number; m: number } {
  const i = y * 12 + (m - 1) + delta;
  return { y: Math.floor(i / 12), m: (i % 12) + 1 };
}

/** 그 달 전체 구간(한국 시각 1일 00시 ~ 다음 달 1일 00시) */
export function monthRange(y: number, m: number): { from: Date; to: Date } {
  const n = shiftMonth(y, m, 1);
  return {
    from: new Date(`${y}-${pad2(m)}-01T00:00:00+09:00`),
    to: new Date(`${n.y}-${pad2(n.m)}-01T00:00:00+09:00`),
  };
}

/** DB(0039)가 아직 적용되지 않아 표·함수가 없을 때의 오류인지 */
export function isSetupMissing(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string };
  if (["PGRST202", "PGRST205", "42P01", "42883"].includes(e.code ?? "")) return true;
  const msg = e.message ?? "";
  return /testbed/.test(msg) && /(does not exist|Could not find)/i.test(msg);
}

export const SETUP_MISSING_MSG =
  "테스트베드실 예약 DB가 아직 적용되지 않았습니다. Supabase SQL Editor에서 마이그레이션 0038·0039를 실행해 주세요.";
