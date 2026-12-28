import { z } from "zod";
const nome = z.string().trim().min(1).max(200);
const etapa = nome.max(80);
export const pedidoEtapa = z.discriminatedUnion("acao", [
  z.strictObject({ acao: z.literal("criar_etapa"), funil: nome, novo: etapa }),
  z.strictObject({ acao: z.literal("renomear_etapa"), funil: nome, atual: etapa, novo: etapa }),
  z.strictObject({ acao: z.literal("arquivar_etapa"), funil: nome, atual: etapa }),
]);
export const pedidoVersao = z.strictObject({
  acao: z.enum(["publicar_agente", "reverter_agente"]),
  agente: nome,
  numero: z.number().int().positive(),
});
const base = { id: z.uuid(), operacao: z.uuid(), impressao: z.string().length(64) };
export const passoEtapa = z.strictObject({
  ...base,
  tipo: z.literal("etapa_do_funil"),
  pedido: pedidoEtapa,
  alvo: z.uuid().nullable(),
});
export const passoVersao = z.strictObject({
  ...base,
  tipo: z.literal("versao_do_agente"),
  pedido: pedidoVersao,
  alvo: z.uuid(),
  publicada: z.uuid().nullable(),
  anterior: z.number().int().nullable(),
  pausado: z.boolean(),
  modelo: nome,
  ferramentas: z.array(z.string()),
  canal: z.uuid().nullable(),
});
export type Etapa = z.infer<typeof passoEtapa>;
export type Versao = z.infer<typeof passoVersao>;
