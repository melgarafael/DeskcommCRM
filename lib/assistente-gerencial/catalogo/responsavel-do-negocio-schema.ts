import { z } from "zod";

const nome = z.string().trim().min(1).max(200);
export const alvoDoNegocio = z.strictObject({
  negocio: nome,
  pessoa: nome.nullable(),
  regra: nome.nullable(),
});
export const pedidoResponsavelDoNegocio = alvoDoNegocio.extend({
  responsavel: nome,
  substituir: nome.nullable().optional(),
});
export const passoResponsavelDoNegocio = z.strictObject({
  tipo: z.literal("responsavel_do_negocio"),
  id: z.uuid(),
  operacao: z.uuid(),
  fichaId: z.uuid(),
  funil: z.uuid(),
  etapa: z.uuid(),
  versao: z.string(),
  titulo: nome,
  pessoa: nome,
  anterior: z.strictObject({ id: z.uuid(), nome }).optional(),
  usuario: z.uuid(),
  nome,
  alvo: alvoDoNegocio,
  diagnostico: z
    .strictObject({ regra: z.uuid(), nome, versao: z.string(), evento: z.uuid(), em: z.string() })
    .nullable(),
});
export type PassoResponsavelDoNegocio = z.infer<typeof passoResponsavelDoNegocio>;
