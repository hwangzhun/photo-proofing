import { cookies } from "next/headers";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { admin } from "@/server/http";
import { db } from "@/server/db";

export default async function Layout({ children }: { children: React.ReactNode }) {
  const user = await admin();
  const workspace = await db.workspaceSettings.findUnique({ where: { ownerId: user.id } });
  const sidebarOpen = (await cookies()).get("sidebar_state")?.value !== "false";
  return <DashboardShell name={user.name} email={user.email} studio={workspace?.studioName || "摄影工作室"} sidebarOpen={sidebarOpen}>{children}</DashboardShell>;
}
