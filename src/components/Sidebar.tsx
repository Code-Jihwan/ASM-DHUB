"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BookOpen,
  CalendarClock,
  ChartPie,
  FlaskConical,
  LogOut,
  Map,
  Megaphone,
  Settings,
  User,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import type { Banner } from "@/lib/types";

type Props = {
  name: string;
  isAdmin: boolean;
};

/** short: 모바일 하단 탭에 쓰는 짧은 라벨(없으면 label). 탭은 폭을 균등 분할해서 긴 라벨이 넘친다. */
type NavItem = { href: string; label: string; icon: LucideIcon; short?: string };

function navItems(isAdmin: boolean): NavItem[] {
  const items: NavItem[] = [{ href: "/", label: "좌석 예약", icon: Map }];
  // 테스트베드실 예약은 아직 준비 중이라 관리자에게만 보인다 — '좌석 예약' 바로 아래.
  if (isAdmin) {
    items.push({ href: "/testbed", label: "테스트베드실 예약", short: "테스트", icon: FlaskConical });
  }
  items.push({ href: "/guide", label: "사용 방법", icon: BookOpen });
  // 회의실 현황은 전체 공개(조회 전용) — '사용 방법' 바로 아래에 끼워 넣는다.
  items.push({ href: "/rooms", label: "회의실 현황", icon: CalendarClock });
  items.push({ href: "/me", label: "마이페이지", icon: User });
  // 관리자가 아니면 눌러도 서버에서 되돌려보내므로 아예 감춘다.
  // 라벨을 짧게 둔다. 모바일 하단 탭은 폭을 균등 분할해서, 길면 좁은 화면에서 넘친다.
  if (isAdmin) {
    items.push({ href: "/admin", label: "관리자페이지", icon: Settings });
    items.push({ href: "/stats", label: "이용 분석", icon: ChartPie });
    items.push({ href: "/announcement", label: "팝업/배너 공지", icon: Megaphone });
  }
  return items;
}

async function signOut() {
  const supabase = createClient();
  await supabase.auth.signOut();
  window.location.href = "/login";
}

/**
 * PC 사이드바 하단 배너 공지. banner(id=1)가 active이고 이미지가 있을 때만 노출한다.
 * 화면이 충분히 높을 때만 보여(짧은 화면에서 로그아웃이 밀리지 않게), 4:5 비율로 렌더한다.
 * 이미지는 외부(Storage 공개 URL)라 next/image 대신 <img>를 쓴다.
 */
function SidebarBanner() {
  const [banner, setBanner] = useState<Banner | null>(null);

  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("banner")
      .select("image_url, link_url, alt, active")
      .eq("id", 1)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled) return;
        const b = data as Banner | null;
        if (b && b.active && b.image_url) setBanner(b);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!banner?.image_url) return null;

  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={banner.image_url}
      alt={banner.alt || "배너 공지"}
      className="aspect-[4/5] w-full rounded-2xl border border-neutral-200 object-cover"
    />
  );

  return (
    <div className="mx-5 mt-3 hidden [@media(min-height:800px)]:block">
      {banner.link_url ? (
        <a href={banner.link_url} target="_blank" rel="noopener noreferrer" className="block">
          {img}
        </a>
      ) : (
        img
      )}
    </div>
  );
}

/**
 * ASM 워드마크 + 서비스명.
 * public/logo-asm.svg 는 "Symbol Mark.ai"(PDF 호환)를 벡터 그대로 변환한 것이다.
 * 가로:세로가 약 2.76:1이라 높이만 고정하고 폭은 흐르게 둔다.
 * SVG라 Next 이미지 최적화를 태울 이유가 없어 unoptimized로 내보낸다.
 */
function Logo({ height = "h-6" }: { height?: string }) {
  return (
    <Link
      href="/"
      aria-label="@@자리요 좌석 예약"
      className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
    >
      <Image
        src="/logo-asm.svg"
        alt="ASM"
        width={193}
        height={70}
        unoptimized
        priority
        className={`${height} w-auto shrink-0`}
      />
      <span className="h-4 w-px shrink-0 bg-neutral-200" />
      <h1 className="text-lg font-black tracking-tighter text-neutral-900">@@자리요</h1>
    </Link>
  );
}

/** 데스크톱 좌측 내비. 모바일에서는 감추고 MobileTabBar가 대신한다. */
export function Sidebar({ name, isAdmin }: Props) {
  const pathname = usePathname();
  const items = navItems(isAdmin);

  return (
    <aside className="z-10 hidden h-dvh w-[240px] shrink-0 flex-col border-r border-neutral-200 bg-white shadow-[4px_0_24px_rgba(0,0,0,0.02)] md:flex">
      <div className="px-6 py-7">
        <Logo />
      </div>

      <nav className="flex flex-col gap-1.5 px-5 py-2">
        {items.map(({ href, label, icon: Icon }) => {
          const active = pathname === href;
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={`flex items-center gap-3.5 rounded-xl px-4 py-3 text-sm font-bold transition-all ${
                active
                  ? "bg-neutral-900 text-white shadow-md"
                  : "text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900"
              }`}
            >
              <Icon className={`h-5 w-5 ${active ? "text-white" : "text-neutral-400"}`} />
              {label}
            </Link>
          );
        })}
      </nav>

      <SidebarBanner />

      <div className="mt-auto border-t border-neutral-100 bg-neutral-50/50 p-5">
        <p className="px-4 pb-2 text-sm font-bold text-neutral-900">{name}</p>
        <button
          type="button"
          onClick={signOut}
          className="flex w-full items-center gap-3.5 rounded-xl px-4 py-3 text-sm font-bold text-red-500 transition-all hover:bg-red-50 hover:text-red-600"
        >
          <LogOut className="h-5 w-5" />
          로그아웃
        </button>
      </div>
    </aside>
  );
}

/** 모바일 상단 바. 로고와 이름만 둔다. */
export function MobileHeader({ name }: { name: string }) {
  return (
    <header className="flex items-center justify-between border-b border-neutral-200 bg-white px-5 py-3.5 md:hidden">
      <Logo />
      <span className="text-sm font-bold text-neutral-500">{name}</span>
    </header>
  );
}

/** 모바일 하단 탭바. 사이드바 항목에 로그아웃을 더한다. */
export function MobileTabBar({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  const items = navItems(isAdmin);

  return (
    <nav className="pb-safe fixed inset-x-0 bottom-0 z-30 grid grid-flow-col border-t border-neutral-200 bg-white/95 backdrop-blur md:hidden">
      {items.map(({ href, label, short, icon: Icon }) => {
        const active = pathname === href;
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`flex flex-col items-center gap-1 py-2.5 text-[11px] font-bold transition-colors ${
              active ? "text-neutral-900" : "text-neutral-400"
            }`}
          >
            <Icon className="h-5 w-5" />
            {short ?? label}
          </Link>
        );
      })}
      <button
        type="button"
        onClick={signOut}
        className="flex flex-col items-center gap-1 py-2.5 text-[11px] font-bold text-red-500"
      >
        <LogOut className="h-5 w-5" />
        로그아웃
      </button>
    </nav>
  );
}
