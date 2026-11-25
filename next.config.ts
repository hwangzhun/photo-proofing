import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  poweredByHeader: false,
  turbopack: {
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
  async headers() {
    const storage = process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT;
    const storageHost = storage ? new URL(storage).origin : "https://*.amazonaws.com";
    const csp = [
      "default-src 'self'", "base-uri 'self'", "object-src 'none'", "frame-ancestors 'none'",
      "form-action 'self'", `img-src 'self' data: blob: ${storageHost}`,
      `connect-src 'self' ${storageHost}${process.env.NODE_ENV === "development" ? " ws: wss:" : ""}`,
      "style-src 'self' 'unsafe-inline'",
      `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
      "worker-src 'self' blob:",
    ].join("; ");
    return [{ source: "/:path*", headers: [
      { key: "Content-Security-Policy", value: csp },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Robots-Tag", value: "noindex, nofollow" },
    ] }, { source: "/gallery/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
    { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }] }];
  },
};
export default nextConfig;
