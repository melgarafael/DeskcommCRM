/**
 * «ESTAMOS COM O ATENDIMENTO HUMANO» NÃO É PEDIDO DE PESSOA (issue 5631).
 *
 * ## O defeito relatado (v1.132.0, Prospecção)
 *
 * O lead, dono de uma loja, descreveu o próprio negócio: "No momento estamos
 * com o atendimento humano, nos horários que estão mais tranquilos". O padrão
 * `/\batendimento\s+humano\b/` de `human-handoff.ts` casava a expressão em
 * QUALQUER contexto, o turno passava a conversa antes do modelo, marcava
 * `force_human` e o lead recebia "Já estou chamando alguém da equipe…" no meio
 * de uma conversa de vendas.
 *
 * ## O que este arquivo prova
 *
 *   1. a frase do relato (e outras descrições do próprio atendimento) NÃO
 *      dispara a passagem determinística — o turno segue para o MODELO, que tem
 *      a tool `request_human_handoff` e decide;
 *   2. os PEDIDOS reais com "atendimento humano" continuam disparando, também
 *      sem histórico nenhum;
 *   3. os pedidos clássicos dos outros padrões seguem intactos.
 *
 * A expressão exercitada é a MESMA do turno (`inbound-turn.ts`):
 * `detectHumanHandoffRequest(texto) && !ehRespostaDeRobo(texto, historico)`.
 */
import { describe, expect, it } from "vitest";

import {
  detectHumanHandoffRequest,
  ehRespostaDeRobo,
  type MensagemDoHistorico,
} from "@/lib/agent-engine/agent/human-handoff";

function pedidoDeGente(texto: string, historico: readonly MensagemDoHistorico[]): boolean {
  return detectHumanHandoffRequest(texto) && !ehRespostaDeRobo(texto, historico);
}

/** Conversa de Prospecção já em andamento: a nossa abertura foi há 20 minutos. */
function historicoDeProspeccaoEmAndamento(): MensagemDoHistorico[] {
  const abertura = new Date(Date.now() - 20 * 60_000).toISOString();
  const resposta = new Date(Date.now() - 15 * 60_000).toISOString();
  return [
    { direction: "outbound", body: "Olá! Vi a loja de vocês e queria entender como é o atendimento hoje.", sent_at: abertura },
    { direction: "inbound", body: "Oi, tudo bem? Pode falar.", sent_at: resposta },
  ];
}

const FRASE_DO_RELATO = "No momento estamos com o atendimento humano, nos horários que estão mais tranquilos";

describe("1 — descrever o próprio atendimento NÃO passa a conversa", () => {
  it("a frase do relato segue para o modelo", () => {
    expect(detectHumanHandoffRequest(FRASE_DO_RELATO)).toBe(false);
    expect(pedidoDeGente(FRASE_DO_RELATO, historicoDeProspeccaoEmAndamento())).toBe(false);
    expect(pedidoDeGente(FRASE_DO_RELATO, [])).toBe(false);
  });

  it("outras descrições com a expressão solta também seguem para o modelo", () => {
    for (const frase of [
      "estamos com o atendimento humano",
      "Hoje nosso atendimento humano funciona das 8h às 18h",
      "A gente faz atendimento humano no WhatsApp e no balcão",
      "o atendimento humano aqui é só de manhã, à tarde ninguém responde",
      "Nossos clientes gostam do atendimento humano, por isso ainda não usamos robô",
      "não quero atendimento humano, pode seguir por aqui",
      "a gente chama o atendimento humano de suporte",
      "o atendimento humano agora é só de manhã",
      "Tem atendimento humano? Temos sim, das 8h às 18h",
      "Vocês têm atendimento humano? Sim, mas só no balcão",
    ]) {
      expect(detectHumanHandoffRequest(frase), frase).toBe(false);
    }
  });
});

describe("2 — o PEDIDO com «atendimento humano» continua disparando", () => {
  it("pedidos reais casam, com e sem histórico", () => {
    for (const frase of [
      "preciso de atendimento humano",
      "Quero atendimento humano",
      "queria um atendimento humano, por favor",
      "Gostaria de atendimento humano",
      "prefiro atendimento humano",
      "Solicito atendimento humano",
      "peço atendimento humano",
      "me passa pro atendimento humano",
      "me transfere para o atendimento humano por favor",
      "quero falar com o atendimento humano",
      "Atendimento humano",
      "atendimento humano, por favor!",
      "Boa tarde, atendimento humano",
      "tem atendimento humano?",
      "Vocês têm atendimento humano?",
      // formas que a expressão solta da main cobria e que o primeiro estreitamento perdeu:
      "pode me passar para o atendimento humano?",
      "pode me passar pro atendimento humano",
      "me transferir para o atendimento humano",
      "preciso do atendimento humano",
      "chama o atendimento humano",
      "atendimento humano urgente",
      "atendimento humano agora",
      "tem atendimento humano? preciso resolver um problema",
      "vcs tem atendimento humano?",
      "cadê o atendimento humano?",
      "pode chamar o atendimento humano?",
      "Por favor atendimento humano",
    ]) {
      expect(pedidoDeGente(frase, []), frase).toBe(true);
      expect(pedidoDeGente(frase, historicoDeProspeccaoEmAndamento()), frase).toBe(true);
    }
  });
});

describe("3 — os pedidos clássicos dos outros padrões seguem intactos", () => {
  it("falar com atendente / me passa para uma pessoa / humano de verdade", () => {
    for (const frase of [
      "quero falar com uma pessoa",
      "me passa para um atendente, por favor",
      "Quero falar com um atendente para fechar.",
      "quero um humano de verdade",
    ]) {
      expect(detectHumanHandoffRequest(frase), frase).toBe(true);
    }
  });
});
