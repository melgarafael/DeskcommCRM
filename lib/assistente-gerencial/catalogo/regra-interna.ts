import { z } from "zod";

const etiqueta = z
  .string()
  .min(2)
  .max(100)
  .refine((v) => v === v.trim() && !/[{}]/.test(v));
export const adicionarEtiqueta = z.strictObject({
  type: z.literal("add_tag"),
  config: z.strictObject({ destino: z.literal("contato"), tags: z.tuple([etiqueta]) }),
});
export const regraInterna = z.object({
  trigger_event: z.literal("lead.created"),
  trigger_config: z.strictObject({}),
  conditions: z.tuple([
    z.strictObject({
      field: z.literal("contact.tags"),
      op: z.literal("contains"),
      value: etiqueta,
    }),
  ]),
  actions: z.tuple([adicionarEtiqueta]),
});
