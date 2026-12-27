import { z } from "zod";

export const rascunhoDeTarefa = z.strictObject({
  title: z.string().trim().min(1).max(255),
  description: z.string().trim().max(1500),
  prazo: z.iso.date().nullable(),
  hora: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable(),
  para_mim: z.boolean(),
});
export type RascunhoDeTarefa = z.infer<typeof rascunhoDeTarefa>;
