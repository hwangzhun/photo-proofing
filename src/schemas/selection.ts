import { z } from "zod";
export const selectionStatus = z.enum(["UNDECIDED", "SELECTED", "MAYBE", "REJECTED"]);
export const selectionPatch = z.object({ photoId: z.uuid(), status: selectionStatus.optional(), isFavorite: z.boolean().optional(), note: z.string().trim().max(1000).optional() })
  .refine(value => value.status !== undefined || value.isFavorite !== undefined || value.note !== undefined);
export const patchesInput = z.object({
  revision: z.number().int().min(0), changes: z.array(selectionPatch).min(1).max(150)
    .refine(changes => new Set(changes.map(change => change.photoId)).size === changes.length),
});
export const revisionInput = z.object({ revision: z.number().int().min(0) });
export type SelectionPatch = z.output<typeof selectionPatch>;
export type PhotoMark = { status: z.output<typeof selectionStatus>; isFavorite: boolean; note: string };
export type Summary = { revision: number; locked: boolean; submittedAt: string | null; counts: { all: number; recommended: number; favorite: number; selected: number; maybe: number; rejected: number; notes: number }; extra: number; fee: number };
export const snapshotRow = z.object({
  photoId: z.uuid(), filename: z.string(), stem: z.string(), group: z.string().nullable(), status: selectionStatus, isFavorite: z.boolean(), note: z.string(),
});
export type SnapshotRow = z.output<typeof snapshotRow>;
