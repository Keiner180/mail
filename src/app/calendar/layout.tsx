import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import SessionGuard from "@/components/security/SessionGuard";

export const dynamic = "force-dynamic";

export default async function CalendarLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getSessionUser();
  if (!user) {
    redirect("/auth/login?from=/calendar");
  }

  return (
    <>
      <SessionGuard />
      {children}
    </>
  );
}
