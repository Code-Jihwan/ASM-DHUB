import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { AppShell } from "@/components/AppShell";
import { TestbedPage } from "@/components/TestbedPage";

export const dynamic = "force-dynamic";

/** 테스트베드실 예약. 아직 준비 중이라 관리자만 볼 수 있다(사이드바에서도 관리자에게만 노출). */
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

  return (
    <AppShell name={profile.name as string} isAdmin variant="scroll">
      <TestbedPage />
    </AppShell>
  );
}
