import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { db } from "@/server/db";

export const auth = betterAuth({
  appName: "Photo Proofing",
  baseURL: process.env.BETTER_AUTH_URL || process.env.APP_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  database: prismaAdapter(db, { provider: "postgresql" }),
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
  rateLimit: {
    enabled: true,
    storage: "database",
    customRules: { "/sign-in/email": { window: 60, max: 8 } },
  },
  advanced: {
    useSecureCookies: (process.env.BETTER_AUTH_URL || process.env.APP_URL || "").startsWith("https://"),
    ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
  },
});
