import { redirect } from "next/navigation";
import { goSession, goSetupStatus } from "@/server/go-backend";
import { AuthShell } from "@/components/layout/auth-shell";
import { AuthUnavailable } from "@/components/layout/auth-unavailable";
import { SetupForm } from "@/components/layout/setup-form";

export default async function SetupPage() {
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
  if (state[1].initialized) redirect("/login");
  return (
    <AuthShell>
      <SetupForm tokenConfigured={state[1].tokenConfigured} />
    </AuthShell>
  );
}
