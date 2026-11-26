import type { NextConfig } from "next";
import { ossCustomEndpoints } from "./src/lib/storage-endpoints";

const nextConfig: NextConfig = {
  output: "standalone",
  agentRules: false,
  poweredByHeader: false,
  logging: {
    incomingRequests: { ignore: [/^\/gallery\//, /^\/api\/gallery\//] },
  },
  turbopack: {
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
  async rewrites() {
    const backend = process.env.GO_BACKEND_URL;
    return backend
      ? [
          {
            source: "/api/:path*",
            destination: `${new URL(backend).origin}/api/:path*`,
          },
        ]
      : [];
  },
  async headers() {
    const storage = process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT;
    const storageUrl = storage ? new URL(storage) : undefined;
    const bucket = process.env.S3_BUCKET || "photo-proofing";
    const storageHosts = storageUrl
      ? [
          storageUrl.origin,
          ...(storageUrl.hostname.includes(".") &&
          !/^\d+(\.\d+){3}$/.test(storageUrl.hostname)
            ? [`${storageUrl.protocol}//${bucket}.${storageUrl.host}`]
            : []),
        ].join(" ")
      : "https://*.amazonaws.com https://*.amazonaws.com.cn";
    const cloudHosts = [
      "https://*.aliyuncs.com",
      "https://*.qiniucs.com",
      "https://*.myqcloud.com",
      ...ossCustomEndpoints(),
    ].join(" ");
    const csp = [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      `img-src 'self' data: blob: ${storageHosts} ${cloudHosts}`,
      `connect-src 'self' ${storageHosts} ${cloudHosts}${process.env.NODE_ENV === "development" ? " ws: wss:" : ""}`,
      "style-src 'self' 'unsafe-inline'",
      `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
      "worker-src 'self' blob:",
    ].join("; ");
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/gallery/:path*",
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
    ];
  },
};
export default nextConfig;
