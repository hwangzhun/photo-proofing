import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Aperture } from "lucide-react";
import { getAuth } from "@/server/auth";
import { LoginForm } from "@/components/layout/login-form";

export default async function LoginPage() {
  const requestHeaders = await headers();
  if (await getAuth().api.getSession({ headers: requestHeaders }))
    redirect("/dashboard");
  return (
    <main className="login-page">
      <div className="login-brand">
        <span className="brand-icon">
          <Aperture size={22} />
        </span>{" "}
        Photo Proofing
      </div>
      <div className="login-content">
        <LoginForm />
      </div>
      <div className="login-footer">摄影工作室 · 私有工作台</div>
    </main>
  );
}
