import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  montarCartoesDaPassagem,
  type PassagemDaConversa,
  type QuemOlha,
} from "@/lib/escalacao/cartao-da-passagem";

/**
 * O CARTÃO NÃO CONTA COMO "JÁ TENTOU" O QUE A CADEIA VETOU (#6093).
 *
 * ═══ O defeito que este arquivo fecha ═══
 *
 * O modelo escreveu a resposta com preço, a cadeia `before_send` vetou antes do
 * envio (`semantic_promise` → código `promise_semantic`) e o cliente recebeu só
 * o aviso genérico de passagem. O cartão "Por que a IA passou para você" listava
 * as duas frases do `o_que_tentei` como já ditas, e quem assumiu a conversa
 * acreditou que o cliente já tinha preço e condições.
 *
 * O rastro do turno existe e é a única fonte que separa "dito ao cliente" de
 * "tentado e barrado": `agent_turn_traces.ferramentas` grava o `send_message`
 * com `estado: falhou` e `codigo: promise_semantic`. O cartão não olhava para
 * ele.
 *
 * ═══ O que se prova aqui ═══
 *
 *   1. com rastro de envio barrado, a frase vetada SAI da lista de tentativas e
 *      aparece numa seção própria, com o código e a frase — e dito que o cliente
 *      NÃO a recebeu;
 *   2. sem rastro, o cartão é o de antes, byte a byte (é o caminho de todo clone
 *      que ainda não tem traço do turno).
 *
 * O que este arquivo NÃO prova: que a tela desenha a seção nova. Isso é do
 * componente (`components/inbox/PassagemCard.tsx`).
 */

const FRASE = "Fecho em 12x de R$ 149 sem juros e garanto a entrega amanhã";

const NINGUEM_ATENDE: QuemOlha = { usuarioId: "u-eu", donoId: null, donoNome: null };

function passagem(over: Partial<PassagemDaConversa> = {}): PassagemDaConversa {
  return {
    id: "p1",
    origem: "pedido_explicito",
    motivo_codigo: "requested_human",
    title: "Desconto no plano anual",
    body: "Cliente comparando com concorrente.",
    notes: "então me passa pra uma pessoa",
    content: null,
    tentativas: [
      { o_que: FRASE, desfecho: "cliente recebeu" },
      { o_que: "Consultou a política de descontos", desfecho: "só vai a 10%" },
    ],
    cliente_avisado: true,
    aviso_motivo_codigo: null,
    caso_id: null,
    criado_em: "2026-09-18T12:00:00.000Z",
    reconhecido_em: null,
    reconhecido_por: null,
    reconhecido_por_nome: null,
    ...over,
  };
}

/** O `send_message` como o coletor do turno grava: erro de ensino + código. */
const RASTRO_COM_VETO = [
  { nome: "search_knowledge", estado: "ok", erro: null, duracao_ms: 12 },
  {
    nome: "send_message",
    estado: "falhou",
    erro: `frase suspeita: "${FRASE}" — isso é uma promessa/compromisso fora do playbook que a validação de valores estruturados não pega.`,
    codigo: "promise_semantic",
    duracao_ms: 90,
  },
  { nome: "send_message", estado: "ok", erro: null, duracao_ms: 40 },
];

describe("cartao-da-passagem-nao-conta-o-veto", () => {
  it("mensagem vetada antes do envio nao aparece como ja tentada", () => {
    const c = montarCartoesDaPassagem(
      [passagem({ envios_do_turno: RASTRO_COM_VETO })],
      NINGUEM_ATENDE,
    )[0]!;

    // A frase que a cadeia barrou não pode estar na seção "A IA já tentou".
    expect(c.tentativas.map((t) => t.o_que)).not.toContain(FRASE);
    expect(c.tentativas.map((t) => t.o_que)).toEqual(["Consultou a política de descontos"]);

    // O que de fato chegou ao cliente, medido pelo rastro: uma mensagem.
    expect(c.enviosDoTurno).not.toBeNull();
    expect(c.enviosDoTurno!.chegaram).toBe(1);

    // O veto fica visível, com o código e a frase, em seção separada.
    expect(c.enviosDoTurno!.vetos).toEqual([
      { codigo: "promise_semantic", frase: FRASE },
    ]);
  });

  it("sem rastro do turno, o cartao e o de antes (nenhuma tentativa some)", () => {
    const c = montarCartoesDaPassagem([passagem()], NINGUEM_ATENDE)[0]!;

    expect(c.tentativas.map((t) => t.o_que)).toEqual([
      FRASE,
      "Consultou a política de descontos",
    ]);
    expect(c.enviosDoTurno).toBeNull();
  });

  it("rastro sem envio barrado nao mexe nas tentativas", () => {
    const rastro = [
      { nome: "send_message", estado: "ok", erro: null, duracao_ms: 40 },
      { nome: "send_message", estado: "ok", erro: null, duracao_ms: 35 },
    ];
    const c = montarCartoesDaPassagem(
      [passagem({ envios_do_turno: rastro })],
      NINGUEM_ATENDE,
    )[0]!;

    expect(c.tentativas).toHaveLength(2);
    expect(c.enviosDoTurno!.chegaram).toBe(2);
    expect(c.enviosDoTurno!.vetos).toEqual([]);
  });

  it("rastro torto (nao e lista) e tratado como ausencia de rastro", () => {
    const c = montarCartoesDaPassagem(
      [passagem({ envios_do_turno: { ferramentas: [] } })],
      NINGUEM_ATENDE,
    )[0]!;

    expect(c.tentativas).toHaveLength(2);
    expect(c.enviosDoTurno).toBeNull();
  });

  it("passagem anonimizada nao expoe frase vetada", () => {
    const c = montarCartoesDaPassagem(
      [
        passagem({
          envios_do_turno: RASTRO_COM_VETO,
          body: "Cliente Anonimizado — o contexto desta passagem foi apagado.",
        }),
      ],
      NINGUEM_ATENDE,
    )[0]!;

    expect(c.anonimizada).toBe(true);
    expect(c.enviosDoTurno).toBeNull();
    expect(c.tentativas).toEqual([]);
  });

  /**
   * A decisão não vale nada se ninguém a desenha nem se a rota não a alimenta.
   * Este caso lê o repositório — é o que mantém o arquivo na suíte de cercas,
   * e o que reprova um conserto que só exista dentro de `lib/`.
   */
  it("a tela desenha o veto e a rota liga o rastro a passagem", () => {
    const raiz = join(__dirname, "..", "..");
    const cartao = readFileSync(join(raiz, "components/inbox/PassagemCard.tsx"), "utf-8");
    const rota = readFileSync(
      join(raiz, "app/api/v1/conversations/[id]/passagens/route.ts"),
      "utf-8",
    );

    // A seção existe, mostra a frase e o código, e diz que o cliente não recebeu.
    expect(cartao).toContain("envios.vetos");
    expect(cartao).toContain("{veto.codigo}");
    expect(cartao).toContain("Barrado antes do envio");
    // Sem ligação na rota, `envios_do_turno` nunca chega e a seção nunca aparece.
    expect(rota).toContain("ferramentasDoTurnoDaPassagem");
    expect(rota).toContain("agent_turn_traces");
  });
});
