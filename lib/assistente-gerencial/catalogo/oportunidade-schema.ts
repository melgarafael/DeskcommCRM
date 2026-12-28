import { z } from "zod";

const texto = z.string().trim().min(1);
const alvo = { pessoa: texto.max(200), negocio: texto.max(200).nullable() };
export const consultaOportunidade = z.strictObject({
  consulta: z.discriminatedUnion("fonte", [
    z.strictObject({ fonte: z.literal("modelos"), slug: texto.max(100).nullable() }),
    z.strictObject({ fonte: z.literal("site"), ...alvo }),
    z.strictObject({ fonte: z.literal("diagnostico"), ...alvo }),
    z.strictObject({
      fonte: z.literal("campos"),
      negocio: texto.max(200),
      pessoa: texto.max(200).nullable(),
      arquivo: texto.max(500),
    }),
  ]),
});

export const ajusteDocumento = z.strictObject({
  tipo: z.literal("sugerir_campo"),
  referencia: z.uuid(),
  campo: texto.max(100),
  valor: texto.max(500),
  trecho: texto.max(500),
});
const conteudo = z.strictObject({
  segmento: texto.max(120).nullable(),
  cnpj: texto.max(18).nullable(),
  resumo: texto.max(4000).nullable(),
  oferta: texto.max(2000).nullable(),
});
export const ajusteDiagnostico = z.strictObject({
  tipo: z.literal("diagnostico_comercial"),
  referencia: z.uuid(),
  alteracoes: conteudo,
});
export const passoDocumento = z.strictObject({
  tipo: z.literal("sugerir_campo"),
  id: z.uuid(),
  negocio: z.uuid(),
  contatoId: z.uuid(),
  nome: z.string(),
  pessoa: z.string(),
  funil: z.uuid(),
  anexo: z.uuid(),
  arquivo: z.string(),
  campo: z.string(),
  rotulo: z.string(),
  trecho: z.string(),
  valor: z.string(),
  atual: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  proposto: z.union([z.string(), z.number(), z.boolean()]),
});
export const passoDiagnostico = z.strictObject({
  tipo: z.literal("diagnostico_comercial"),
  id: z.uuid(),
  operacao: z.uuid(),
  nome: z.string(),
  versao: z.string(),
  antes: conteudo,
  depois: conteudo,
});
export type PassoDocumento = z.infer<typeof passoDocumento>;
export type PassoDiagnostico = z.infer<typeof passoDiagnostico>;
