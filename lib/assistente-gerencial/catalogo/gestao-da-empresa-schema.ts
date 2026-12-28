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
export const leituraDeGestao = z.discriminatedUnion("area", [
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
