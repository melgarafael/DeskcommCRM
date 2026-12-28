import { z } from "zod";

const nome = z.string().trim().min(1).max(60);
export const pedidoDeSetor = z.strictObject({
  setor: nome,
  alteracao: z.discriminatedUnion("campo", [
    z.strictObject({ campo: z.literal("nome"), valor: nome }),
    z.strictObject({
      campo: z.literal("descricao"),
      valor: z.string().trim().min(1).max(280).nullable(),
    }),
  ]),
});
export const passoDeSetor = z.strictObject({
  tipo: z.literal("editar_setor"),
  id: z.uuid(),
  operacao: z.uuid(),
  versao: z.string(),
  nome,
  descricao: z.string().nullable(),
  alteracao: pedidoDeSetor.shape.alteracao,
});
export type PassoDeSetor = z.infer<typeof passoDeSetor>;
const mesDeMeta = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/);
const escopoDaMeta = z.discriminatedUnion("escopo", [
  z.strictObject({ escopo: z.literal("empresa") }),
  z.strictObject({ escopo: z.literal("funil"), nome: z.string().trim().min(1).max(160) }),
]);
const dadosDaMeta = z.strictObject({ mes: mesDeMeta, destino: escopoDaMeta });
export const pedidoDeMeta = dadosDaMeta.extend({
  indicador: z.enum(["vendas_ganhas", "valor_vendido"]),
  alvo: z.number().int().positive().max(2000000000),
  moeda: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
});
export const passoDeMeta = pedidoDeMeta.extend({
  tipo: z.literal("meta_mensal"),
  funil: z.uuid().nullable(),
  anterior: z.strictObject({ id: z.uuid(), alvo: z.number(), updated_at: z.string() }).nullable(),
});
export type PassoDeMeta = z.infer<typeof passoDeMeta>;
export const leituraDeGestao = z.discriminatedUnion("area", [
  dadosDaMeta.extend({ area: z.literal("metas") }),
  z.strictObject({ area: z.literal("consumo_assistente") }),
  z.strictObject({
    area: z.literal("modulos"),
    busca: z.string().trim().min(1).max(100).nullable(),
  }),
  z.strictObject({
    area: z.literal("conversao"),
    funil: nome.nullable(),
    de: z.iso.date().nullable(),
    ate: z.iso.date().nullable(),
  }),
  z.strictObject({
    area: z.literal("versoes_agente"),
    agente: z.string().trim().min(1).max(200),
    numero: z.number().int().positive().nullable(),
  }),
  z.strictObject({
    area: z.literal("contagem_de_negocios"),
    funil: nome.nullable(),
    etapa: nome.nullable(),
    situacao: z.enum(["open", "won", "lost"]).nullable(),
    por_etapa: z.boolean(),
  }),
  z.strictObject({
    area: z.literal("previsao"),
    funil: nome,
    mes: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .nullable(),
  }),
  z.strictObject({
    area: z.literal("risco"),
    horas_minimas: z.number().int().min(0).max(2000).nullable(),
  }),
  z.strictObject({ area: z.literal("equipe"), nome: nome.nullable() }),
  z.strictObject({ area: z.literal("privacidade"), pessoa: nome.nullable() }),
  z.strictObject({ area: z.literal("contatos_novos"), de: z.iso.date(), ate: z.iso.date() }),
  z.strictObject({ area: z.literal("loja_nuvemshop") }),
  z.strictObject({ area: z.literal("setores"), nome: nome.nullable() }),
  z.strictObject({
    area: z.literal("recursos_opcionais"),
    busca: z.string().trim().min(1).max(100),
  }),
]);
