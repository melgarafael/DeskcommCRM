import { z } from "zod";

export const tarefaProposta = z.strictObject({
  title: z.string().trim().min(1).max(255),
  description: z.string().trim().max(1500),
  alvo_conferido: z.uuid().optional(),
  prazo: z.iso.date().optional(),
  hora: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  para_mim: z.boolean().optional(),
});

export type TarefaProposta = z.infer<typeof tarefaProposta> & {
  vinculo?: import("./radar").VinculoDoRadar;
  prazo_iso?: string;
};
