"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { humanizeDbError } from "@/lib/errors";
import { parseRange } from "@/lib/policy";
import { useNow } from "@/lib/useNow";
import {
  SETUP_MISSING_MSG,
  STATUS_META,
  TESTBED,
  addDaysYmd,
  displayStatus,
  fmtSpan,
  fmtYmd,
  hourStart,
  isSetupMissing,
  kstYmd,
  monthCells,
  pad2,
  shiftMonth,
} from "@/lib/testbed";
import type { TestbedBooking } from "@/lib/types";

const CARD = "rounded-3xl border border-neutral-200 bg-white p-5 shadow-sm md:p-6";
const EMPTY =
  "rounded-2xl border border-dashed border-neutral-200 px-4 py-10 text-center text-sm font-bold break-keep text-neutral-500";
// 키보드 포커스 링. 색 전환(FADE)에 outline 을 넣지 않아 링이 서서히 나타나지 않고 바로 보인다.
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900";
const FADE = "transition-[color,background-color,border-color]";
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const HOURS = Array.from(
  { length: TESTBED.closeHour - TESTBED.openHour },
  (_, i) => TESTBED.openHour + i,
);
const DAY_MS = 86_400_000;

type SlotState = "free" | "past" | "far" | "taken" | "minePending" | "mineApproved";

// 글자 대비는 칸 배경 위에서 4.5:1 이상. 고를 수 없는 칸도 읽을 수는 있게 두고, 굵기·바탕·커서로 구분한다.
const SLOT_STYLE: Record<SlotState, { label: string; cls: string }> = {
  free: {
    label: "신청 가능",
    cls: "cursor-pointer border-neutral-200 bg-white text-neutral-800 hover:border-neutral-900 active:bg-neutral-100",
  },
  past: { label: "지난 시간", cls: "cursor-not-allowed border-neutral-100 bg-neutral-50 text-neutral-500" },
  far: { label: "신청 기간 밖", cls: "cursor-not-allowed border-neutral-100 bg-neutral-50 text-neutral-500" },
  taken: { label: "예약 확정", cls: "cursor-not-allowed border-rose-200 bg-rose-50 text-rose-700" },
  // 테두리는 달력 점과 같은 amber-600(한 상태는 어디서나 한 색)
  minePending: {
    label: "내 신청 대기",
    cls: "cursor-not-allowed border-amber-600 bg-amber-50 text-amber-800",
  },
  mineApproved: {
    label: "내 예약 확정",
    cls: "cursor-not-allowed border-emerald-700 bg-emerald-700 text-white",
  },
};
const SELECTED = "cursor-pointer border-sky-700 bg-sky-700 text-white shadow-md active:bg-sky-800";

const LEGEND: { label: string; cls: string }[] = [
  { label: "선택됨", cls: "border-sky-700 bg-sky-700" },
  { label: "내 신청 대기", cls: "border-amber-600 bg-amber-50" },
  { label: "내 예약 확정", cls: "border-emerald-700 bg-emerald-700" },
  { label: "예약 확정", cls: "border-rose-200 bg-rose-50" },
];

type Props = { userId: string; isAdmin: boolean };
type Sel = { date: string; start: number; end: number };
type Span = { start: Date; end: Date };

/**
 * 테스트베드실 예약: 달력에서 날짜를 고르고, 1시간 칸으로 시간을 골라 신청한다.
 * 관리자가 승인하면 '내 신청'의 상태가 바뀐다(실시간 반영). 규칙의 최종 판정은 DB(0039)가 한다.
 */
export function TestbedPage({ userId, isAdmin }: Props) {
  const supabase = useMemo(() => createClient(), []);
  const now = useNow();

  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useState<{ y: number; m: number } | null>(null);
  const [sel, setSel] = useState<Sel | null>(null);
  const [purpose, setPurpose] = useState("");
  const [mine, setMine] = useState<TestbedBooking[]>([]);
  const [busy, setBusy] = useState<Span[]>([]);
  // 확정 시간을 아직 못 받았거나 실패하면 신청을 막는다(겹치는 칸을 빈칸으로 오인하지 않게).
  const [busyStatus, setBusyStatus] = useState<"loading" | "ok" | "error">("loading");
  const [loaded, setLoaded] = useState(false);
  const [setupMissing, setSetupMissing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // id 는 같은 문구가 연달아 와도 새 알림으로 다시 띄우기 위한 것(타이머 재시작, 화면 낭독기도 다시 읽음)
  const [toast, setToast] = useState<{ text: string; id: number } | null>(null);
  const flash = (text: string) => setToast((t) => ({ text, id: (t?.id ?? 0) + 1 }));
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  const today = now ? kstYmd(now) : null;
  // 오늘 마지막 칸(19시)이 이미 시작됐으면 기본 날짜를 내일로 둔다.
  const defaultDate =
    today && now
      ? hourStart(today, TESTBED.closeHour - 1) > now
        ? today
        : addDaysYmd(today, 1)
      : null;
  const selDate = picked ?? defaultDate;
  const lastDate = today ? addDaysYmd(today, TESTBED.bookAheadDays) : null;
  const vy = view?.y ?? (selDate ? Number(selDate.slice(0, 4)) : 0);
  const vm = view?.m ?? (selDate ? Number(selDate.slice(5, 7)) : 0);

  // 신청 가능한 기간 전체(오늘 ~ 30일 뒤)의 확정(승인) 시간을 한 번에 받는다.
  // 달력에서 보이는 달과 무관하므로, 달을 넘겨도 선택한 날짜의 확정 칸이 그대로 막혀 보인다.
  // 누가 예약했는지는 오지 않는다.
  useEffect(() => {
    if (!today || !lastDate) return;
    let cancelled = false;
    supabase
      .rpc("testbed_busy", {
        p_from: hourStart(today, 0).toISOString(),
        p_to: hourStart(addDaysYmd(lastDate, 1), 0).toISOString(),
      })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          if (isSetupMissing(error)) setSetupMissing(true);
          else setBusyStatus("error");
          return;
        }
        setBusy(((data ?? []) as { period: string }[]).map((r) => parseRange(r.period)));
        setBusyStatus("ok");
      });
    return () => {
      cancelled = true;
    };
  }, [supabase, today, lastDate, refreshKey]);

  // 내 신청(최근 60건)
  useEffect(() => {
    let cancelled = false;
    supabase
      .from("testbed_booking")
      .select("id, user_id, period, purpose, status, reject_reason, decided_at, cancelled_by, cancel_reason, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(60)
      .then(({ data, error }) => {
        if (cancelled) return;
        setLoaded(true);
        if (error) {
          if (isSetupMissing(error)) setSetupMissing(true);
          else setLoadError(humanizeDbError(error));
          return;
        }
        setLoadError(null);
        setSetupMissing(false);
        setMine((data ?? []) as TestbedBooking[]);
      });
    return () => {
      cancelled = true;
    };
  }, [supabase, userId, refreshKey]);

  // 승인·반려가 나면 바로 반영(실시간). 탭에 돌아올 때도 다시 읽는다.
  useEffect(() => {
    const ch = supabase
      .channel(`testbed-${userId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "testbed_booking" }, refresh)
      .subscribe();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    // 실시간은 내 신청만 오고 남의 승인은 오지 않으므로, 화면이 보이는 동안 1분마다 다시 읽는다.
    const tick = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      supabase.removeChannel(ch);
      clearInterval(tick);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [supabase, userId, refresh]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  // 내 대기·승인 시간. 승인 없이 시작 시간이 지난 대기 신청은 더 이상 승인될 수 없어 빼 둔다(DB도 같다).
  const mineSpans = useMemo(
    () =>
      now
        ? mine
            .map((b) => ({ ...parseRange(b.period), status: b.status }))
            .filter((x) => x.status === "approved" || (x.status === "pending" && x.start > now))
        : [],
    [mine, now],
  );

  // 날짜별 점: 확정이 있으면 초록, 대기만 있으면 주황
  const dayMarks = useMemo(() => {
    const m = new Map<string, "approved" | "pending">();
    for (const s of mineSpans) {
      const d = kstYmd(s.start);
      if (s.status === "approved" || !m.has(d)) m.set(d, s.status === "approved" ? "approved" : "pending");
    }
    return m;
  }, [mineSpans]);

  function slotState(h: number): SlotState {
    if (!selDate || !now) return "past";
    const s = hourStart(selDate, h);
    const e = hourStart(selDate, h + 1);
    if (s <= now) return "past";
    if (s.getTime() > now.getTime() + TESTBED.bookAheadDays * DAY_MS) return "far";
    const hit = mineSpans.find((x) => x.start < e && x.end > s);
    if (hit) return hit.status === "approved" ? "mineApproved" : "minePending";
    if (busy.some((x) => x.start < e && x.end > s)) return "taken";
    return "free";
  }

  const hoursOf = (x: Sel) => Array.from({ length: x.end - x.start }, (_, i) => x.start + i);
  // 고른 칸이 그사이 확정되거나 지나가면 선택을 푼다(막힌 칸이 '선택됨'으로 가려지지 않게).
  const curSel =
    sel && sel.date === selDate && hoursOf(sel).every((h) => slotState(h) === "free") ? sel : null;

  // 한 칸을 누르면 1시간 선택, 다른 칸을 누르면 그 칸까지 늘린다(사이가 모두 비어 있을 때).
  // 선택 안의 칸을 누르면 그 1시간으로 줄이고, 1시간짜리를 다시 누르면 해제한다.
  function onPick(h: number) {
    if (!selDate || slotState(h) !== "free") return;
    if (!curSel) return setSel({ date: selDate, start: h, end: h + 1 });
    if (h >= curSel.start && h < curSel.end) {
      return setSel(curSel.end - curSel.start === 1 ? null : { date: selDate, start: h, end: h + 1 });
    }
    const s = Math.min(curSel.start, h);
    const e = Math.max(curSel.end, h + 1);
    const allFree = Array.from({ length: e - s }, (_, i) => s + i).every((x) => slotState(x) === "free");
    setSel(allFree ? { date: selDate, start: s, end: e } : { date: selDate, start: h, end: h + 1 });
  }

  async function submit() {
    if (!curSel || !selDate || submitting) return;
    setSubmitting(true);
    setActionError(null);
    const { error } = await supabase.rpc("request_testbed", {
      p_start: hourStart(selDate, curSel.start).toISOString(),
      p_end: hourStart(selDate, curSel.end).toISOString(),
      p_purpose: purpose.trim(),
    });
    setSubmitting(false);
    if (error) {
      setActionError(isSetupMissing(error) ? SETUP_MISSING_MSG : humanizeDbError(error));
      refresh();
      return;
    }
    setSel(null);
    setPurpose("");
    flash("신청했습니다. 관리자가 승인하면 ‘승인’으로 바뀝니다.");
    refresh();
  }

  async function cancel(b: TestbedBooking) {
    if (!window.confirm("이 신청을 취소할까요?")) return;
    setCancelling(b.id);
    setActionError(null);
    const { error } = await supabase.rpc("cancel_testbed", { p_id: b.id });
    setCancelling(null);
    if (error) {
      setActionError(humanizeDbError(error));
      refresh();
      return;
    }
    flash("신청을 취소했습니다.");
    refresh();
  }

  // 내 신청: 다가오는 대기·승인을 먼저(빠른 순), 나머지는 최근 순
  const myList = useMemo(() => {
    if (!now) return [];
    const rows = mine.map((b) => ({ b, ...parseRange(b.period) }));
    const isUpcoming = (x: (typeof rows)[number]) =>
      (x.b.status === "pending" || x.b.status === "approved") && x.end > now;
    const upcoming = rows.filter(isUpcoming).sort((a, c) => a.start.getTime() - c.start.getTime());
    const rest = rows.filter((x) => !isUpcoming(x)).sort((a, c) => c.start.getTime() - a.start.getTime());
    return [...upcoming, ...rest];
  }, [mine, now]);

  const header = (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[28px] font-black tracking-tighter text-neutral-900">테스트베드실 예약</h1>
        <p className="mt-1 text-sm font-bold text-pretty break-keep text-neutral-500">
          날짜와 시간을 골라 신청하면 관리자가 승인합니다. 매일 {pad2(TESTBED.openHour)}:00~
          {pad2(TESTBED.closeHour)}:00, 1시간 단위로 {TESTBED.bookAheadDays}일 앞까지 신청할 수 있습니다.
        </p>
      </div>
      {isAdmin && (
        <Link
          href="/admin#testbed"
          className={`relative rounded-full bg-neutral-100 px-3.5 py-2 text-[13px] font-bold text-neutral-700 before:absolute before:-inset-1.5 ${FADE} ${FOCUS} hover:bg-neutral-200 active:bg-neutral-300`}
        >
          접수 관리
        </Link>
      )}
    </header>
  );

  if (!now || !today || !selDate || !lastDate) {
    return (
      <div className="flex flex-col gap-5 md:gap-6">
        {header}
        <div className="grid gap-5 md:gap-6 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
          <div className="h-[380px] animate-pulse rounded-3xl bg-neutral-200/60 motion-reduce:animate-none" />
          <div className="h-[380px] animate-pulse rounded-3xl bg-neutral-200/60 motion-reduce:animate-none" />
        </div>
      </div>
    );
  }

  const thisMonth = { y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) };
  const canPrev = vy * 12 + vm > thisMonth.y * 12 + thisMonth.m;
  const next = shiftMonth(vy, vm, 1);
  const canNext = `${next.y}-${pad2(next.m)}-01` <= lastDate;
  const hours = curSel ? curSel.end - curSel.start : 0;

  return (
    <div className="flex flex-col gap-5 md:gap-6">
      {header}

      {setupMissing && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-3.5 text-sm font-bold break-keep text-amber-800"
        >
          {SETUP_MISSING_MSG}
        </div>
      )}
      {(actionError || loadError) && (
        <div
          role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 px-5 py-3.5 text-sm font-bold break-keep text-red-700"
        >
          {actionError ?? loadError}
        </div>
      )}
      <div className="grid gap-5 md:gap-6 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
        {/* 달력 */}
        <section className={`${CARD} lg:self-start`} aria-label="날짜 선택">
          <div className="mb-4 flex items-center justify-between">
            <button
              type="button"
              aria-label="이전 달"
              disabled={!canPrev}
              onClick={() => setView(shiftMonth(vy, vm, -1))}
              className={`relative flex h-9 w-9 items-center justify-center rounded-xl text-neutral-800 before:absolute before:-inset-1 ${FADE} ${FOCUS} enabled:hover:bg-neutral-100 enabled:active:bg-neutral-200 disabled:cursor-not-allowed disabled:text-neutral-500`}
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <h2 className="text-lg font-black tracking-tight text-neutral-900 tabular-nums">
              {vy}년 {vm}월
            </h2>
            <button
              type="button"
              aria-label="다음 달"
              disabled={!canNext}
              onClick={() => setView(next)}
              className={`relative flex h-9 w-9 items-center justify-center rounded-xl text-neutral-800 before:absolute before:-inset-1 ${FADE} ${FOCUS} enabled:hover:bg-neutral-100 enabled:active:bg-neutral-200 disabled:cursor-not-allowed disabled:text-neutral-500`}
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1 pb-1 text-center text-[12px] font-bold">
            {WEEK.map((w, i) => (
              <span
                key={w}
                className={i === 0 ? "text-rose-700" : i === 6 ? "text-sky-700" : "text-neutral-500"}
              >
                {w}
              </span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {monthCells(vy, vm).map((ymd, i) => {
              if (!ymd) return <span key={`e-${i}`} aria-hidden />;
              const disabled = ymd < today || ymd > lastDate;
              const selected = ymd === selDate;
              const mark = dayMarks.get(ymd);
              // 점은 색으로만 상태를 보이므로, 화면 낭독기에는 날짜와 함께 상태를 글자로 읽힌다.
              const markLabel = mark ? SLOT_STYLE[mark === "approved" ? "mineApproved" : "minePending"].label : null;
              return (
                <button
                  key={ymd}
                  type="button"
                  disabled={disabled}
                  aria-pressed={selected}
                  aria-current={ymd === today ? "date" : undefined}
                  aria-label={markLabel ? `${fmtYmd(ymd)}, ${markLabel}` : fmtYmd(ymd)}
                  onClick={() => setPicked(ymd)}
                  className={`relative flex aspect-square items-center justify-center rounded-xl text-[14px] tabular-nums ${FADE} ${FOCUS} ${
                    selected
                      ? "bg-neutral-900 font-bold text-white shadow-md"
                      : disabled
                        ? "cursor-not-allowed font-medium text-neutral-500"
                        : "font-bold text-neutral-800 hover:bg-neutral-100 active:bg-neutral-200"
                  } ${ymd === today && !selected ? "ring-1 ring-inset ring-neutral-300" : ""}`}
                >
                  {Number(ymd.slice(8, 10))}
                  {mark && (
                    <span
                      aria-hidden
                      className={`absolute bottom-1.5 h-1.5 w-1.5 rounded-full ${
                        mark === "approved" ? "bg-emerald-700" : "bg-amber-600"
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>
          {/* 점 색은 흰 바탕과 검은 선택 칸 위에서 모두 3:1 이상. 시간 칸·범례와 같은 단계(초록 emerald-700, 주황 amber-600) */}
          <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] font-bold text-neutral-500">
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-600" />내 신청 대기
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-700" />내 예약 확정
            </span>
          </div>
        </section>

        {/* 시간 선택 + 신청 */}
        <section className={CARD} aria-label="시간 선택">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-black tracking-tight text-neutral-900">{fmtYmd(selDate)}</h2>
            <span className="text-[13px] font-bold break-keep text-neutral-500">
              시작 칸과 끝 칸을 차례로 누르세요
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {HOURS.map((h) => {
              const st = slotState(h);
              const inSel = curSel !== null && h >= curSel.start && h < curSel.end;
              const meta = SLOT_STYLE[st];
              const dim = !inSel && (st === "past" || st === "far");
              return (
                <button
                  key={h}
                  type="button"
                  disabled={st !== "free"}
                  aria-pressed={inSel}
                  // <wbr> 때문에 계산된 이름이 '08:00 ~09:00'이 되어 낭독기가 범위를 빼고 읽는다. 보이는 글자 그대로 이름을 준다.
                  aria-label={`${pad2(h)}:00~${pad2(h + 1)}:00 ${inSel ? "선택됨" : meta.label}`}
                  onClick={() => onPick(h)}
                  className={`flex flex-col items-start gap-0.5 rounded-2xl border px-3.5 py-3 text-left ${FADE} ${FOCUS} ${
                    inSel ? SELECTED : meta.cls
                  }`}
                >
                  {/* '~'는 숫자 사이에서 줄바꿈 자리가 되지 않는다. 좁은 칸에서는 '~' 앞에서 두 줄로 내려가게 자리를 둔다. */}
                  <span className={`text-[15px] tabular-nums ${dim ? "font-bold" : "font-black"}`}>
                    {pad2(h)}:00
                    <wbr />
                    <span className="font-medium">~{pad2(h + 1)}:00</span>
                  </span>
                  <span className="text-[11px] font-bold">{inSel ? "선택됨" : meta.label}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] font-bold text-neutral-500">
            {LEGEND.map((l) => (
              <span key={l.label} className="flex items-center gap-1.5">
                <span className={`h-3 w-3 rounded border ${l.cls}`} />
                {l.label}
              </span>
            ))}
          </div>

          <div className="mt-5 flex flex-col gap-3 rounded-2xl bg-neutral-50 p-4">
            <p className="text-sm font-black break-keep text-neutral-900 tabular-nums">
              {curSel ? (
                <>
                  {fmtYmd(selDate)} {pad2(curSel.start)}:00~{pad2(curSel.end)}:00{" "}
                  <span className="font-bold text-neutral-600">{hours}시간</span>
                </>
              ) : (
                "시간을 선택하세요"
              )}
            </p>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="testbed-purpose" className="text-[13px] font-bold text-neutral-700">
                사용 목적 <span className="font-medium text-neutral-500">(선택)</span>
              </label>
              {/* 칸 테두리는 주변 바탕과 3:1 이상. 포커스 링은 안쪽에 그려 테두리 두께가 변하지 않는다. */}
              <input
                id="testbed-purpose"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                maxLength={TESTBED.purposeMax}
                placeholder="예: 앱 실기기 테스트"
                className={`w-full rounded-xl border border-neutral-500/80 bg-white px-3.5 py-2.5 text-sm font-medium text-neutral-900 ${FADE} placeholder:text-neutral-500 hover:border-neutral-600 focus-visible:outline-2 focus-visible:-outline-offset-3 focus-visible:outline-neutral-900`}
              />
            </div>
            <button
              type="button"
              onClick={submit}
              disabled={!curSel || submitting || setupMissing || busyStatus !== "ok"}
              className={`rounded-xl bg-neutral-900 px-4 py-3 text-sm font-black text-white ${FADE} ${FOCUS} enabled:hover:bg-neutral-800 enabled:active:bg-neutral-950 disabled:cursor-not-allowed disabled:bg-white disabled:text-neutral-500`}
            >
              {submitting ? "신청 중…" : "신청하기"}
            </button>
            {busyStatus === "error" ? (
              <p className="text-[12px] font-bold leading-relaxed break-keep text-amber-800">
                확정된 시간을 불러오지 못했습니다. 잠시 뒤 자동으로 다시 시도합니다.
              </p>
            ) : (
              <p className="text-[12px] font-medium leading-relaxed break-keep text-neutral-500">
                관리자가 승인하면 확정됩니다. 같은 시간에 다른 신청이 먼저 승인되면 자동으로 반려될 수 있습니다.
              </p>
            )}
          </div>
        </section>
      </div>

      {/* 내 신청 */}
      <section className={CARD}>
        <h2 className="mb-4 flex items-center gap-2 text-lg font-black tracking-tight text-neutral-900">
          내 신청
          {myList.length > 0 && (
            <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-bold text-neutral-600 tabular-nums">
              {myList.length}
            </span>
          )}
        </h2>
        {!loaded ? (
          <div className="h-24 animate-pulse rounded-2xl bg-neutral-100 motion-reduce:animate-none" />
        ) : myList.length === 0 ? (
          <p className={EMPTY}>아직 신청한 내역이 없습니다.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-neutral-100">
            {myList.map(({ b, start, end }) => {
              const meta = STATUS_META[displayStatus(b.status, start, now)];
              const canCancel = (b.status === "pending" || b.status === "approved") && start > now;
              const byAdmin = b.status === "cancelled" && !!b.cancelled_by && b.cancelled_by !== b.user_id;
              return (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                  <div className="min-w-0">
                    <p className="text-[15px] font-black text-neutral-900 tabular-nums">{fmtSpan(start, end)}</p>
                    {b.purpose && (
                      <p className="mt-0.5 break-words text-[13px] font-medium text-neutral-500">{b.purpose}</p>
                    )}
                    {b.status === "rejected" && b.reject_reason && (
                      <p className="mt-0.5 text-[13px] font-bold break-words break-keep text-rose-700">
                        반려 사유: {b.reject_reason}
                      </p>
                    )}
                    {byAdmin && (
                      <p className="mt-0.5 text-[13px] font-bold break-words break-keep text-rose-700">
                        관리자가 취소했습니다.{b.cancel_reason ? ` 사유: ${b.cancel_reason}` : ""}
                      </p>
                    )}
                  </div>
                  {/* ml-auto: 좁은 화면에서 다음 줄로 내려가도 상태·취소는 늘 오른쪽 끝에 선다 */}
                  <div className="ml-auto flex shrink-0 items-center gap-2">
                    <span className={`rounded-full px-2.5 py-1 text-[12px] font-black ${meta.cls}`}>
                      {meta.label}
                    </span>
                    {canCancel && (
                      <button
                        type="button"
                        onClick={() => cancel(b)}
                        disabled={cancelling === b.id}
                        aria-label={`${fmtSpan(start, end)} 신청 ${cancelling === b.id ? "취소 중…" : "취소"}`}
                        className={`relative rounded-lg border border-neutral-200 px-2.5 py-1 text-[12px] font-bold text-neutral-600 before:absolute before:-inset-2 ${FADE} ${FOCUS} enabled:hover:bg-neutral-50 enabled:active:bg-neutral-100 disabled:cursor-not-allowed disabled:text-neutral-500`}
                      >
                        {cancelling === b.id ? "취소 중…" : "취소"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 완료 알림. 좌석 예약 화면과 같은 하단 알약이라 화면 흐름을 밀지 않고, 아래로 스크롤해 취소해도 보인다.
          알림 영역(role=status)은 늘 두고 안의 내용만 바꿔야 화면 낭독기가 빠짐없이 읽는다. */}
      <div
        role="status"
        className="fixed bottom-24 left-1/2 z-40 w-max max-w-[calc(100%-2rem)] -translate-x-1/2 md:bottom-8"
      >
        {toast && (
          <p
            key={toast.id}
            className="rounded-full bg-neutral-900 px-5 py-2.5 text-center text-sm font-bold text-balance break-keep text-white shadow-lg"
          >
            {toast.text}
          </p>
        )}
      </div>
    </div>
  );
}
