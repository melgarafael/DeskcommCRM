import { z } from "zod";
import { tagSchema } from "@/lib/schemas/tags";
const nome = tagSchema.refine((v) => !/[\p{C}]/u.test(v));
export const consultarEtiquetas = z.strictObject({ nomes: z.array(nome).min(1).max(12) });
export const pedidoDeEtiquetas = z
  .strictObject({
    etiquetas: z
      .array(
        z.strictObject({
          nome,
          cor: z
            .string()
            .regex(/^#[a-fA-F0-9]{6}$/)
            .nullable(),
        }),
      )
      .min(1)
      .max(12),
  })
  .refine((p) => new Set(p.etiquetas.map((x) => x.nome.toLowerCase())).size === p.etiquetas.length);
export type PedidoDeEtiquetas = z.infer<typeof pedidoDeEtiquetas>;
export const passoEtiqueta = z.strictObject({
  tipo: z.literal("etiqueta"),
  id: z.uuid(),
  instante: z.iso.datetime(),
  nome,
  modo: z.enum(["criar", "usar"]),
  cor: z.string().nullable(),
  base: z.string(),
});
export type Etiqueta = z.infer<typeof passoEtiqueta>;
