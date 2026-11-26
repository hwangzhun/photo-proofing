import { Aperture } from "lucide-react";

export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="login-page">
      <div className="login-brand">
        <span className="brand-icon">
          <Aperture size={22} />
        </span>
        Photo Proofing
      </div>
      <div className="login-content">{children}</div>
      <div className="login-footer">摄影工作室 · 私有工作台</div>
    </main>
  );
}
