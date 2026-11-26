import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { adminRead, goSession } from "@/server/go-backend";
import { TimeZoneProvider } from "@/components/layout/time-zone";
import { defaultTimeZone } from "@/lib/dates";

export default async function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await goSession();
  if (!session) redirect("/login");
  const { user } = session;
  const { workspace } = await adminRead<{
    workspace: { studioName: string; timezone: string };
  }>("/api/settings");
  const sidebarOpen = (await cookies()).get("sidebar_state")?.value !== "false";
  return (
    <DashboardShell
      name={user.name}
      email={user.email}
      studio={workspace?.studioName || "摄影工作室"}
      sidebarOpen={sidebarOpen}
    >
      <TimeZoneProvider value={workspace?.timezone || defaultTimeZone}>
        {children}
      </TimeZoneProvider>
    </DashboardShell>
  );
}
