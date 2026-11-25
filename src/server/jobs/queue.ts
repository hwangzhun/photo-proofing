import { PgBoss, fromPrisma } from "pg-boss";
import type { Prisma } from "@prisma/client";

export const queues = {
  image: "photo-image",
  watermark: "photo-watermark",
  cleanup: "photo-cleanup",
  export: "photo-export",
  sweep: "photo-sweep",
};
type Queue = (typeof queues)[keyof typeof queues];
const scope = globalThis as typeof globalThis & {
  proofingProducer?: Promise<PgBoss>;
};

export async function startBoss(worker = false) {
  const boss = new PgBoss({
    connectionString: process.env.DATABASE_URL,
    supervise: worker,
    schedule: worker,
    max: worker ? 8 : 3,
  });
  boss.on("error", (error) => console.error("Queue error", error.name));
  await boss.start();
  for (const queue of Object.values(queues))
    await boss.createQueue(queue, {
      retryLimit: 3,
      retryDelay: 5,
      retryBackoff: true,
      expireInSeconds:
        queue === queues.export || queue === queues.watermark ? 3600 : 300,
    });
  return boss;
}

export async function enqueue(
  tx: Prisma.TransactionClient,
  queue: Queue,
  id: string,
  options: { regenerateWatermark?: boolean } = {},
) {
  scope.proofingProducer ??= startBoss().catch((error) => {
    delete scope.proofingProducer;
    throw error;
  });
  const boss = await scope.proofingProducer;
  await boss.send(queue, { id, ...options }, { db: fromPrisma(tx) });
}
