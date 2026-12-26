import { passoDeImplantacao } from "./implantacao-schema";
import { z } from "zod";

const nome = z.string().trim().min(2).max(200);
const id = z.uuid();
const instante = z.iso.datetime({ offset: true });
const grupo = z.discriminatedUnion("por", [
  z.strictObject({ por: z.literal("nomes"), nomes: z.array(nome).min(1).max(4) }),
  z.strictObject({
    por: z.literal("etiqueta"),
    etiqueta: nome,
    dia_do_cadastro: z.iso.date().nullable(),
  }),
]);
export const pedidoDePlano = z.strictObject({
  publico: grupo.nullable(),
  passos: z
    .array(
      z.discriminatedUnion("tipo", [
        z.strictObject({ tipo: z.literal("regra"), nome: nome.nullable(), ativa: z.boolean() }),
        z.strictObject({
          tipo: z.literal("negocio"),
          funil: nome,
          etapa: nome.nullable(),
          titulo: nome,
        }),
        z.strictObject({
          tipo: z.literal("tarefa"),
          titulo: nome,
          dia: z.iso.date(),
          hora: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        }),
      ]),
    )
    .min(1)
    .max(6),
});
export type PedidoDePlano = z.infer<typeof pedidoDePlano>;

const pessoa = z.strictObject({ id, nome: z.string(), versao: instante });
const passo = z.discriminatedUnion("tipo", [
  passoDeImplantacao,
  z.strictObject({
    tipo: z.literal("regra"),
    id,
    nome: z.string(),
    versao: instante,
    ativa: z.boolean(),
    entrada: nome,
    saida: nome,
  }),
  z.strictObject({
    tipo: z.literal("negocio"),
    contato: pessoa,
    funil: pessoa,
    etapa: pessoa,
    titulo: z.string(),
    existente: pessoa.nullable(),
  }),
  z.strictObject({
    tipo: z.literal("tarefa"),
    contato: pessoa,
    titulo: nome,
    prazo: instante,
    negocio: z.number().int().nonnegative().nullable(),
  }),
]);
const recibo = z.strictObject({ id, versao: instante, estado: z.string().optional() });
export const dadosDoPlano = z.strictObject({
  id,
  org: id,
  usuario: id,
  vence: instante,
  fuso: z.string().max(80),
  publico: grupo.nullable(),
  dependencias: z
    .strictObject({ canal: z.boolean().nullable(), credencial: z.boolean().nullable() })
    .optional(),
  passos: z.array(passo).min(1).max(12),
  // Um marcador por passo com criação anterior, protegido pela assinatura.
  geracoes: z.array(id.nullable()).max(12).optional(),
  conferidos: z.array(recibo).max(12),
});
export const planoAssinado = z.strictObject({
  dados: dadosDoPlano,
  assinatura: z.string().regex(/^[a-f0-9]{64}$/),
});
export const confirmacaoDePasso = z.strictObject({
  plano: planoAssinado,
  acao: z.enum(["confirmar", "conferir", "encerrar"]),
});
export type Passo = z.infer<typeof passo>;
export type ReciboDoPasso = z.infer<typeof recibo>;
export type DadosDoPlano = z.infer<typeof dadosDoPlano>;
export type Plano = z.infer<typeof planoAssinado>;
