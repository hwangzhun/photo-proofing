import { redirect } from "next/navigation";
import { goSession, goSetupStatus } from "@/server/go-backend";
import { LoginForm } from "@/components/layout/login-form";
import { AuthShell } from "@/components/layout/auth-shell";
import { AuthUnavailable } from "@/components/layout/auth-unavailable";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ initialized?: string }>;
}) {
  const state = await Promise.all([goSession(), goSetupStatus()]).catch(
    () => null,
  );
  if (!state)
    return (
      <AuthShell>
        <AuthUnavailable />
      </AuthShell>
    );
  if (state[0]) redirect("/dashboard");
  if (!state[1].initialized) redirect("/setup");
  return (
    <AuthShell>
      <LoginForm initialized={(await searchParams).initialized === "1"} />
    </AuthShell>
  );
}
