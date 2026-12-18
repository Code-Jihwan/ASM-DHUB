import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { AppShell } from "@/components/AppShell";
import { TestbedPage } from "@/components/TestbedPage";

export const dynamic = "force-dynamic";

/**
 * 테스트베드실 예약. 연수생이 날짜·시간을 골라 신청하고, 관리자가 관리자 페이지에서 승인한다.
 * 지금은 준비 단계라 관리자만 볼 수 있다(사이드바에서도 관리자에게만 노출).
 * 연수생에게 열 때는 아래 is_admin 리다이렉트와 Sidebar 의 isAdmin 조건을 함께 푼다.
 */
export default async function Testbed() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profile")
    .select("name, is_admin")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!profile) redirect("/onboarding");
  if (!profile.is_admin) redirect("/");

  const isAdmin = !!profile.is_admin;
  return (
    <AppShell name={profile.name as string} isAdmin={isAdmin} variant="scroll">
      <TestbedPage userId={user.id} isAdmin={isAdmin} />
    </AppShell>
  );
}
