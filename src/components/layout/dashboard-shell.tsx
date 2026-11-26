"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Aperture, ChevronDown, Database, FolderOpen, Gauge, LogOut, Settings2, SunMoon, WandSparkles } from "lucide-react";
import { json } from "@/lib/api";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage } from "@/components/ui/breadcrumb";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";

const nav = [
  { path: "/dashboard", label: "工作台", Icon: Gauge },
  { path: "/projects", label: "项目管理", Icon: FolderOpen },
  { path: "/retouch", label: "修图任务", Icon: WandSparkles },
  { path: "/storage", label: "存储管理", Icon: Database },
  { path: "/settings", label: "系统设置", Icon: Settings2 },
];

export function DashboardShell({ children, name, email, studio, sidebarOpen }: { children: React.ReactNode; name: string; email: string; studio: string; sidebarOpen: boolean }) {
  const path = usePathname();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const current = nav.find(({ path: link }) => path === link || path.startsWith(link + "/"));
  return <SidebarProvider defaultOpen={sidebarOpen} className="dashboard-shell">
    <Sidebar collapsible="icon" aria-label="工作台导航">
      <SidebarHeader>
        <SidebarMenu><SidebarMenuItem><SidebarMenuButton asChild size="lg">
          <Link href="/dashboard"><span className="brand-icon"><Aperture size={19} /></span><span className="brand-text"><strong>Photo Proofing</strong><small>{studio}</small></span></Link>
        </SidebarMenuButton></SidebarMenuItem></SidebarMenu>
      </SidebarHeader>
      <SidebarContent><SidebarGroup><SidebarGroupLabel>工作空间</SidebarGroupLabel><SidebarMenu>
        {nav.map(({ path: href, label, Icon }) => <SidebarMenuItem key={href}>
          <SidebarMenuButton asChild isActive={current?.path === href} tooltip={label}><Link href={href}><Icon /><span>{label}</span></Link></SidebarMenuButton>
        </SidebarMenuItem>)}
      </SidebarMenu></SidebarGroup></SidebarContent>
      <SidebarFooter><SidebarMenu><SidebarMenuItem><DropdownMenu>
        <DropdownMenuTrigger asChild><SidebarMenuButton size="lg"><span className="user-avatar">{name.slice(0, 1)}</span><span className="brand-text"><strong>{name}</strong><small>{email}</small></span><ChevronDown className="ml-auto" /></SidebarMenuButton></DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start"><DropdownMenuItem onSelect={async () => { try {
          await json("/api/auth/sign-out", "POST");
          router.replace("/login");
          router.refresh();
        } catch {
          toast.error("退出失败，请重试。");
        } }}><LogOut /> 退出登录</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu></SidebarMenuItem></SidebarMenu></SidebarFooter>
    </Sidebar>
    <SidebarInset>
      <header className="dashboard-header">
        <SidebarTrigger aria-label="切换侧栏" /><Separator orientation="vertical" className="data-[orientation=vertical]:h-4" />
        <Breadcrumb><BreadcrumbList><BreadcrumbItem><BreadcrumbPage>{current?.label || "工作台"}</BreadcrumbPage></BreadcrumbItem></BreadcrumbList></Breadcrumb>
        <Button className="ml-auto" variant="ghost" size="icon" aria-label="切换浅色或深色主题" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}><SunMoon size={17} /></Button>
      </header>
      <main className="dashboard-main">{children}</main>
    </SidebarInset>
  </SidebarProvider>;
}
