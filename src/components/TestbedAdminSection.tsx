"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { FlaskConical } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { humanizeDbError } from "@/lib/errors";
import { parseRange } from "@/lib/policy";
import { useNow } from "@/lib/useNow";
import {
  SETUP_MISSING_MSG,
  STATUS_META,
  displayStatus,
  fmtSpan,
  fmtStamp,
  isSetupMissing,
} from "@/lib/testbed";
import type { TestbedAdminRow } from "@/lib/types";

const CARD = "rounded-3xl border border-neutral-200 bg-white p-5 shadow-sm md:p-6";
const EMPTY =
  "rounded-2xl border border-dashed border-neutral-200 px-4 py-10 text-center text-sm font-bold text-neutral-400";

type Tab = "pending" | "upcoming" | "all";
const TABS: { key: Tab; label: string }[] = [
  { key: "pending", label: "승인 대기" },
  { key: "upcoming", label: "확정 예정" },
  { key: "all", label: "전체 (최근 30일)" },
];
type Item = { r: TestbedAdminRow; start: Date; end: Date };

/**
 * 관리자 페이지 안의 '테스트베드실 접수' 칸. 연수생 신청을 승인하거나 반려한다.
 * 승인하면 같은 시간에 겹치는 다른 대기 신청은 DB가 자동으로 반려한다(0039 admin_decide_testbed).
 */
export function TestbedAdminSection() {
  const supabase = useMemo(() => createClient(), []);
  const now = useNow();
  const [rows, setRows] = useState<TestbedAdminRow[] | null>(null);
  const [tab, setTab] = useState<Tab>("pending");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [setupMissing, setSetupMissing] = useState(false);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    supabase.rpc("admin_list_testbed").then(({ data, error }) => {
      if (cancelled) return;
      if (error) {
        if (isSetupMissing(error)) {
          setSetupMissing(true);
          setRows([]);
        } else {
          // 잠깐의 실패로 이미 보이던 목록을 비우지 않는다('대기 없음'으로 오인 방지).
          setLoadError(humanizeDbError(error));
          setRows((prev) => prev ?? []);
        }
        return;
      }
      setLoadError(null);
      setSetupMissing(false);
      setRows((data ?? []) as TestbedAdminRow[]);
    });
    return () => {
      cancelled = true;
    };
  }, [supabase, refreshKey]);

  // 새 신청·취소가 들어오면 바로 반영(실시간). 탭에 돌아올 때도 다시 읽는다.
  useEffect(() => {
    const ch = supabase
      .channel("testbed-admin")
      .on("postgres_changes", { event: "*", schema: "public", table: "testbed_booking" }, refresh)
      .subscribe();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      supabase.removeChannel(ch);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [supabase, refresh]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const items: Item[] = useMemo(
    () => (rows ?? []).map((r) => ({ r, ...parseRange(r.period) })),
    [rows],
  );
  // 승인 대기: 시작 전인 대기 신청만. 승인 없이 시작 시간이 지난 것은 승인할 수 없어 '전체'에서만 보인다.
  const pending = useMemo(
    () =>
      now
        ? items
            .filter((x) => x.r.status === "pending" && x.start > now)
            .sort((a, b) => a.start.getTime() - b.start.getTime())
        : [],
    [items, now],
  );
  const upcoming = useMemo(
    () =>
      now
        ? items
            .filter((x) => x.r.status === "approved" && x.end > now)
            .sort((a, b) => a.start.getTime() - b.start.getTime())
        : [],
    [items, now],
  );
  const all = useMemo(
    () => [...items].sort((a, b) => b.start.getTime() - a.start.getTime()),
    [items],
  );
  const list = tab === "pending" ? pending : tab === "upcoming" ? upcoming : all;
  const counts: Record<Tab, number> = { pending: pending.length, upcoming: upcoming.length, all: all.length };

  // 이 신청과 시간이 겹치는 다른 대기 신청 수(승인하면 자동 반려될 수)
  const overlapCount = (x: Item) =>
    pending.filter((y) => y.r.id !== x.r.id && y.start < x.end && y.end > x.start).length;

  async function cancelApproved(x: Item) {
    const who = `${x.r.name ?? "신청자"}${x.r.team ? `(${x.r.team})` : ""}`;
    const input = window.prompt(
      `${who}님의 ${fmtSpan(x.start, x.end)} 예약을 취소합니다.\n취소 사유를 적어 주세요(선택, 200자 이내).`,
      "",
    );
    if (input === null) return;
    setWorkingId(x.r.id);
    setActionError(null);
    const { error } = await supabase.rpc("admin_cancel_testbed", {
      p_id: x.r.id,
      p_reason: input.trim().slice(0, 200) || null,
    });
    setWorkingId(null);
    if (error) {
      setActionError(humanizeDbError(error));
      refresh();
      return;
    }
    setNotice("예약을 취소했습니다. 그 시간은 다시 신청할 수 있습니다.");
    refresh();
  }

  async function decide(x: Item, approve: boolean) {
    const who = `${x.r.name ?? "신청자"}${x.r.team ? `(${x.r.team})` : ""}`;
    let reason: string | null = null;
    if (approve) {
      const n = overlapCount(x);
      const msg =
        `${who}님의 ${fmtSpan(x.start, x.end)} 신청을 승인할까요?` +
        (n > 0 ? `\n지금 같은 시간에 겹치는 대기 신청 ${n}건은 자동으로 반려됩니다.` : "");
      if (!window.confirm(msg)) return;
    } else {
      const input = window.prompt(`${who}님의 신청을 반려합니다.\n반려 사유를 적어 주세요(선택, 200자 이내).`, "");
      if (input === null) return;
      reason = input.trim().slice(0, 200) || null;
    }

    setWorkingId(x.r.id);
    setActionError(null);
    const { error } = await supabase.rpc("admin_decide_testbed", {
      p_id: x.r.id,
      p_approve: approve,
      p_reason: reason,
    });
    setWorkingId(null);
    if (error) {
      setActionError(humanizeDbError(error));
      refresh();
      return;
    }
    // 실제로 몇 건이 반려됐는지는 DB 기준이라(목록이 늦을 수 있음) 숫자는 적지 않는다.
    setNotice(
      approve
        ? overlapCount(x) > 0
          ? "승인했습니다. 겹치던 대기 신청은 자동으로 반려했습니다."
          : "승인했습니다."
        : "반려했습니다.",
    );
    refresh();
  }

  return (
    <section id="testbed" className={`${CARD} scroll-mt-6`}>
      <h2 className="mb-1 flex items-center gap-2 text-lg font-black tracking-tight text-neutral-900">
        <FlaskConical className="h-5 w-5 text-neutral-500" />
        테스트베드실 접수
        {pending.length > 0 && (
          <span className="rounded-full bg-red-500 px-2 py-0.5 text-xs font-bold text-white tabular-nums">
            {pending.length}
          </span>
        )}
      </h2>
      <p className="mb-4 text-[13px] font-medium text-neutral-500">
        연수생이 신청한 날짜·시간을 승인하거나 반려합니다. 승인하면 같은 시간에 겹치는 다른 대기 신청은
        자동으로 반려됩니다.{" "}
        <Link href="/testbed" className="font-bold text-neutral-700 underline-offset-2 hover:underline">
          신청 화면 보기
        </Link>
      </p>

      {setupMissing && (
        <div
          role="alert"
          className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-3.5 text-sm font-bold text-amber-800"
        >
          {SETUP_MISSING_MSG}
        </div>
      )}
      {(actionError || loadError) && (
        <div
          role="alert"
          className="mb-4 rounded-2xl border border-red-200 bg-red-50 px-5 py-3.5 text-sm font-bold text-red-700"
        >
          {actionError ?? loadError}
        </div>
      )}
      {notice && (
        <div className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-3.5 text-sm font-bold text-emerald-700">
          {notice}
        </div>
      )}

      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map(({ key, label }) => {
          const active = tab === key;
          const count = counts[key];
          return (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[13px] font-bold transition-all ${
                active ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-500 hover:bg-neutral-200"
              }`}
            >
              {label}
              {count > 0 && (
                <span
                  className={`rounded-full px-1.5 text-[10px] font-bold tabular-nums ${
                    active
                      ? "bg-white/20 text-white"
                      : key === "pending"
                        ? "bg-red-500 text-white"
                        : "bg-neutral-300 text-white"
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {rows === null || !now ? (
        <div className="h-24 animate-pulse rounded-2xl bg-neutral-100" />
      ) : list.length === 0 ? (
        <p className={EMPTY}>
          {tab === "pending" ? "승인을 기다리는 신청이 없습니다." : tab === "upcoming" ? "확정된 예정 예약이 없습니다." : "최근 30일 신청이 없습니다."}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-neutral-100">
          {list.map((x) => {
            const ds = displayStatus(x.r.status, x.start, now);
            const meta = STATUS_META[ds];
            const n = ds === "pending" ? overlapCount(x) : 0;
            const working = workingId === x.r.id;
            const cancelledByAdmin =
              x.r.status === "cancelled" && !!x.r.cancelled_by && x.r.cancelled_by !== x.r.user_id;
            return (
              <li
                key={x.r.id}
                className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[15px] font-black text-neutral-900 tabular-nums">{fmtSpan(x.start, x.end)}</p>
                    <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-black ${meta.cls}`}>{meta.label}</span>
                    {n > 0 && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-black text-amber-800">
                        겹침 {n}건
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[13px] font-bold text-neutral-700">
                    {x.r.name ?? "(이름 없음)"}
                    {x.r.team && <span className="font-medium text-neutral-400"> · {x.r.team}</span>}
                  </p>
                  {x.r.purpose && (
                    <p className="mt-0.5 break-words text-[13px] font-medium text-neutral-500">{x.r.purpose}</p>
                  )}
                  {x.r.status === "rejected" && x.r.reject_reason && (
                    <p className="mt-0.5 text-[13px] font-bold text-rose-600">반려 사유 · {x.r.reject_reason}</p>
                  )}
                  {x.r.status === "cancelled" && (
                    <p className="mt-0.5 text-[13px] font-bold text-neutral-500">
                      {cancelledByAdmin
                        ? `관리자 취소${x.r.cancel_reason ? ` · ${x.r.cancel_reason}` : ""}`
                        : "신청자 본인 취소"}
                    </p>
                  )}
                  <p className="mt-0.5 text-[11px] font-medium text-neutral-400">신청 {fmtStamp(x.r.created_at)}</p>
                </div>
                {x.r.status === "approved" && x.end > now && (
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      onClick={() => cancelApproved(x)}
                      disabled={working}
                      className="rounded-xl border border-neutral-200 px-4 py-2 text-sm font-bold text-neutral-700 transition-colors hover:bg-neutral-50 disabled:opacity-50"
                    >
                      예약 취소
                    </button>
                  </div>
                )}
                {x.r.status === "pending" && (
                  <div className="flex shrink-0 gap-2">
                    {ds !== "expired" && (
                      <button
                        type="button"
                        onClick={() => decide(x, true)}
                        disabled={working}
                        className="rounded-xl bg-neutral-900 px-4 py-2 text-sm font-black text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-300"
                      >
                        승인
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => decide(x, false)}
                      disabled={working}
                      className="rounded-xl border border-neutral-200 px-4 py-2 text-sm font-bold text-neutral-700 transition-colors hover:bg-neutral-50 disabled:opacity-50"
                    >
                      반려
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
