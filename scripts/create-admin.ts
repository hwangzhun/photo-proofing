import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { z } from "zod";
import { db } from "../src/server/db";

async function main() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const password = Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
  const input = z
    .object({
      email: z.email().max(254),
      name: z.string().trim().min(1).max(100),
      password: z.string().min(15).max(128),
    })
    .parse({
      email: process.argv[2]?.trim().toLowerCase(),
      name: process.argv[3] || "摄影师",
      password,
    });
  const hash = await hashPassword(input.password);
  const id = randomUUID();
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(1397624151)`;
    if (await tx.user.count()) throw new Error("工作室管理员已初始化");
    await tx.user.create({
      data: {
        id,
        email: input.email,
        name: input.name,
        emailVerified: true,
        accounts: {
          create: {
            id: randomUUID(),
            accountId: id,
            providerId: "credential",
            password: hash,
          },
        },
        workspace: { create: {} },
      },
    });
  });
  process.stdout.write("已创建管理员。\n");
}
main()
  .catch(() => {
    process.stderr.write(
      "创建失败。请检查数据库、邮箱、管理员是否已存在，以及密码是否为 15 至 128 个字符。\n",
    );
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
