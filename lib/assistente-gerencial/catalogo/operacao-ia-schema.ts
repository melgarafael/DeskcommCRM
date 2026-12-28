import { consultaDeAtendimento } from "./atendimento-revisado-schema";
import { z } from "zod";
const nome = z.string().trim().min(1).max(255);
const referencia = z.uuid();
const conversa = z.union([referencia, z.literal("selecionada")]);
const instante = z.iso.datetime({ offset: true });
export const consultaOperacao = z.discriminatedUnion("fonte", [
  ...consultaDeAtendimento,
  z.strictObject({ fonte: z.literal("destino_entrada"), nome: nome.max(120) }),
  z.strictObject({
    fonte: z.enum(["canais", "entradas", "regras", "materiais", "melhorias", "fluxos"]),
  }),
  z.strictObject({ fonte: z.literal("recebimentos"), entrada: referencia }),
  z.strictObject({
    fonte: z.literal("execucoes"),
    regra: referencia.nullable(),
    so_falhas: z.boolean(),
  }),
  z.strictObject({
    fonte: z.literal("conhecimento"),
    agente: nome,
    pergunta: z.string().trim().min(1).max(1000),
  }),
  z.strictObject({ fonte: z.literal("retornos"), contato: referencia }),
]);
const comando = z.enum(["pausar_ia", "retirar_pausa", "devolver_atendimento"]);
const motivo = z.string().trim().min(1).max(200);
const compromisso = { motivo, promessa: z.string().trim().min(1).max(1000) };
export const pedidoOperacao = z.discriminatedUnion("acao", [
  z.strictObject({ acao: comando, conversa }),
  z.strictObject({ acao: z.literal("sugerir_reativacao"), negocio: referencia }),
  z.strictObject({ acao: z.literal("iniciar_fluxo"), contato: referencia, fluxo: referencia }),
  z.strictObject({
    acao: z.literal("agendar_retorno"),
    contato: referencia,
    quando: instante.nullable(),
    em_horas: z.number().positive().max(4320).nullable(),
    ...compromisso,
  }),
  z.strictObject({
    acao: z.literal("cancelar_retorno"),
    contato: referencia,
    retorno: referencia,
    motivo,
  }),
]);
export const fluxoEscolhido = z.strictObject({ id: referencia, nome, versao: referencia });
export const passoOperacao = z.strictObject({
  tipo: z.literal("operacao_ia"),
  operacao: referencia,
  id: referencia,
  pessoa: nome,
  fichaId: referencia,
  assinatura: referencia,
  efeito: z.discriminatedUnion("acao", [
    z.strictObject({
      acao: comando,
      canal: nome,
      dono: referencia.nullable(),
      atendente: z.string().nullable(),
      trava: z.boolean(),
    }),
    z.strictObject({
      acao: z.literal("sugerir_reativacao"),
      titulo: nome,
      horas: z.number().positive(),
    }),
    z.strictObject({ acao: z.literal("iniciar_fluxo"), fluxo: fluxoEscolhido }),
    z.strictObject({ acao: z.literal("agendar_retorno"), quando: instante, ...compromisso }),
    z.strictObject({
      acao: z.literal("cancelar_retorno"),
      retorno: referencia,
      quando: instante,
      assunto: z.string(),
      motivo,
    }),
  ]),
});
export type ConsultaOperacao = z.infer<typeof consultaOperacao>;
export type PedidoOperacao = z.infer<typeof pedidoOperacao>;
export type PassoOperacao = z.infer<typeof passoOperacao>;
