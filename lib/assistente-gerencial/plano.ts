import { LIMITE_IMPLANTACAO, TAMANHO_DA_JANELA } from "./janelas-do-plano";
import {
  passo as passoCatalogo,
  dadosDoPlano as dadosCatalogo,
  recibo as reciboCatalogo,
} from "./catalogo/plano";
import { jornadaSchema } from "./jornada";
import { passoNativo } from "./empresa/operacoes-schema";
import { passoEtiqueta } from "./empresa/etiquetas-schema";
import { aplicarModelo } from "./empresa/aplicar-modelo-schema";
import { modelosDeTarefas } from "./empresa/modelos-schema";
import { passoDeAjuste } from "./empresa/schema";
import { passoDeImplantacao } from "./implantacao-schema";
import { z } from "zod";

const nome = z.string().trim().min(2).max(200);
const id = z.uuid();
const instante = z.iso.datetime({ offset: true });
const horario = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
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
          hora: horario,
          responsavel: nome.nullable().optional(),
        }),
        z.strictObject({
          tipo: z.literal("nota_interna"),
          texto: z
            .string()
            .trim()
            .min(1)
            .max(2000)
            .regex(/^[^@]+$/),
        }),
        z.strictObject({ tipo: z.literal("setor_da_conversa"), setor: nome }),
        z.strictObject({
          tipo: z.literal("reservar"),
          agendamento: nome,
          dia: z.iso.date(),
          hora: horario,
          responsavel: nome.nullable(),
        }),
      ]),
    )
    .min(1)
    .max(6),
});
export type PedidoDePlano = z.infer<typeof pedidoDePlano>;

const pessoa = z.strictObject({ id, nome: z.string(), versao: instante });
const alvoDaInbox = {
  contato: pessoa,
  id,
  setor: id.nullable(),
  dono: id.nullable(),
  versao: instante,
  operacao: id,
};
const destinoDaRegra = z.strictObject({ id, name: z.string() });
const provaDaFalha = z.strictObject({
  regra: id,
  nomeRegra: z.string(),
  versaoRegra: instante,
  execucao: id,
  evento: id,
  em: instante,
  negocio: id,
  titulo: z.string(),
  versao: instante,
  funil: id,
  etapa: id,
  busca: z.strictObject({ regra: nome, contato: nome }),
});
const passo = z.discriminatedUnion("tipo", [
  passoNativo,
  passoEtiqueta,
  aplicarModelo,
  modelosDeTarefas,
  passoDeAjuste,
  passoDeImplantacao,
  z.strictObject({ tipo: z.literal("catalogo"), acao: passoCatalogo }),
  z.strictObject({
    tipo: z.literal("corrigir_vendedor"),
    operacao: id,
    contato: pessoa,
    prova: provaDaFalha,
    responsavel: z.strictObject({ id, nome: z.string() }),
  }),
  z.strictObject({
    tipo: z.literal("nota_interna"),
    ...alvoDaInbox,
    texto: z.string().min(1).max(2000),
  }),
  z.strictObject({
    tipo: z.literal("setor_da_conversa"),
    ...alvoDaInbox,
    destino: id,
    nomeSetor: z.string(),
    setorAnterior: z.string().nullable(),
  }),
  z.strictObject({
    tipo: z.literal("reservar"),
    contato: pessoa,
    operacao: id,
    evento: id,
    versaoTipo: z.string(),
    titulo: z.string(),
    dono: id,
    responsavel: z.string(),
    inicio: instante,
    fim: instante,
    fuso: z.string(),
    situacao: z.enum(["pending", "confirmed"]),
  }),
  z.strictObject({
    tipo: z.literal("regra"),
    id,
    nome: z.string(),
    versao: instante,
    ativa: z.boolean(),
    entrada: nome.nullable(),
    saida: nome.nullable(),
    tarefa_da_entrada: z
      .strictObject({
        entrada: z.strictObject({ id, nome: z.string(), ativa: z.boolean() }),
        funil: destinoDaRegra,
        etiqueta: z.string().nullable(),
        responsavel: z.strictObject({ id, nome: z.string() }).nullable(),
        titulo: nome,
        vence_em_dias: z.number().int().min(0).max(365),
      })
      .optional(),
    tarefa_da_etapa: z
      .strictObject({
        funil: destinoDaRegra,
        etapa: destinoDaRegra,
        titulo: nome,
        vence_em_dias: z.number().int().min(0).max(365),
      })
      .optional(),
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
    reposicao: provaDaFalha.optional(),
    responsavel: z.strictObject({ id, nome: z.string() }).optional(),
    negocio: z.number().int().nonnegative().nullable(),
  }),
]);
const recibo = reciboCatalogo.extend({ estado: z.string().optional() });
export const dadosDoPlano = z
  .strictObject({
    id,
    org: id,
    usuario: id,
    vence: instante,
    fuso: z.string().max(80),
    publico: grupo.nullable(),
    jornada: jornadaSchema.optional(),
    studio: z.strictObject({ id: z.uuid(), versao: z.iso.datetime({ offset: true }) }).optional(),
    revisoes_do_pedido: z.array(id).min(2).max(8).optional(),
    catalogo: dadosCatalogo.pick({ objetivo: true, publico: true }).optional(),
    dependencias: z
      .strictObject({ canal: z.boolean().nullable(), credencial: z.boolean().nullable() })
      .optional(),
    passos: z.array(passo).min(1).max(LIMITE_IMPLANTACAO),
    // Uma geração por passo com criação anterior, protegida pela assinatura.
    geracoes: z.array(id.nullable()).max(TAMANHO_DA_JANELA).optional(),
    conferidos: z.array(recibo).max(LIMITE_IMPLANTACAO),
  })
  .refine(
    (d) =>
      d.conferidos.length <= d.passos.length &&
      (d.passos.length <= TAMANHO_DA_JANELA ||
        (!d.catalogo && !d.publico && d.passos.every((p) => p.tipo === "implantacao"))),
  );
export const planoAssinado = z.strictObject({
  dados: dadosDoPlano,
  assinatura: z.string().regex(/^[a-f0-9]{64}$/),
});
export const confirmacaoDePasso = z.strictObject({
  plano: planoAssinado,
  outras: z.array(planoAssinado).min(1).max(7).optional(),
  acao: z.enum(["confirmar", "conferir", "encerrar"]),
});
export type Passo = z.infer<typeof passo>;
export type ReciboDoPasso = z.infer<typeof recibo>;
export type DadosDoPlano = z.infer<typeof dadosDoPlano>;
export type SaldoDoPedido = "proxima" | "pendente" | "conferido" | "rever";
export type Plano = z.infer<typeof planoAssinado>;
