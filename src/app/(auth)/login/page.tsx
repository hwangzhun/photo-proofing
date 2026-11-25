import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Aperture } from "lucide-react";
import { auth } from "@/server/auth";
import { LoginForm } from "@/components/layout/login-form";

export default async function LoginPage() {
  if (await auth.api.getSession({ headers: await headers() })) redirect("/dashboard");
  return (
    <main className="login-page">
      <div className="login-brand"><span className="brand-icon"><Aperture size={22} /></span> Photo Proofing</div>
      <div className="login-content"><LoginForm /></div>
      <div className="login-footer">摄影工作室 · 私有工作台</div>
    </main>
  );
}
