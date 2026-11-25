import { PrismaClient } from "@prisma/client";

const scope = globalThis as typeof globalThis & { photoProofingDb?: PrismaClient };
export const db = scope.photoProofingDb ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") scope.photoProofingDb = db;
