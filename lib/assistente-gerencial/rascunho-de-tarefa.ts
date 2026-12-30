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
  busca: z
    .strictObject({
      contato: z.string().trim().min(2).max(120),
      com_negocio: z.boolean(),
      titulo_negocio: z.string().trim().min(2).max(150).nullable(),
    })
    .nullable(),
});
export const vinculoDaTarefa = z.strictObject({
  contact_id: z.uuid(),
  contato: z.string().min(1).max(500),
  lead_id: z.uuid().nullable(),
  negocio: z.string().max(500).nullable(),
});
export type VinculoDaTarefa = z.infer<typeof vinculoDaTarefa>;
export type BuscaDaTarefa = NonNullable<z.infer<typeof rascunhoDeTarefa>["busca"]>;
export type RascunhoDeTarefa = Omit<z.infer<typeof rascunhoDeTarefa>, "busca"> & {
  opcoes?: VinculoDaTarefa[];
};
