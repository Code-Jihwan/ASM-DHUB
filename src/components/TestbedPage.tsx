import { FlaskConical } from "lucide-react";

const CARD = "rounded-3xl border border-neutral-200 bg-white p-5 shadow-sm md:p-6";

/** 테스트베드실 예약 (준비 중). 지금은 관리자에게만 보이는 빈 페이지다. */
export function TestbedPage() {
  return (
    <div className="flex flex-col gap-5 md:gap-6">
      <header>
        <h1 className="text-[28px] font-black tracking-tighter text-neutral-900">테스트베드실 예약</h1>
        <p className="mt-1 text-sm font-bold text-neutral-500">
          준비 중인 페이지예요. 지금은 관리자에게만 보입니다.
        </p>
      </header>

      <section className={`${CARD} flex flex-col items-center gap-3 py-16 text-center md:py-20`}>
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-neutral-100">
          <FlaskConical className="h-7 w-7 text-neutral-400" />
        </span>
        <p className="text-[15px] font-black text-neutral-900">준비 중</p>
      </section>
    </div>
  );
}
