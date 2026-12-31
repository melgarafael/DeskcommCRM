/**
 * CONSULTAR A BASE SEMPRE ANTES DE RESPONDER — a chave POR AGENTE (#4358, saída 3).
 *
 * ─── O defeito medido ──────────────────────────────────────────────────────
 *
 * A issue pede uma opção para OBRIGAR a consulta à base antes de responder. Até
 * aqui quem decide chamar `search_knowledge` é o MODELO, a cada mensagem
 * (`lib/agent-engine/agent/inbound-turn.ts`, sem `toolChoice` em lugar nenhum do
 * harness), e a configuração do agente não tem chave nenhuma que inverta isso: o
 * dono do agente só consegue pedir por favor, nas instruções. As saídas 1 e 2 da
 * issue foram entregues no #4414; esta é a 3.
 *
 * ─── A decisão de desenho, e por que ela é esta ────────────────────────────
 *
 * A consulta é feita pelo CÓDIGO, com a última mensagem do cliente, antes de o
 * modelo abrir a boca — não por `toolChoice: 'tool'` no primeiro passo. Forçar a
 * ferramenta depende de o provedor obedecer e, quando o modelo devolve texto em
 * vez da chamada, o AI SDK lança `ToolChoiceViolationError` e o TURNO INTEIRO
 * morre: o cliente fica sem resposta por causa de uma garantia que era para
 * melhorar a resposta. A busca determinística nunca emudece o turno — falha vira
 * instrução ao modelo (`searchKnowledge` nunca lança).
 *
 * ─── O que cada caso cobra ─────────────────────────────────────────────────
 *
 *  1. a chave entra no schema do `config` (default DESLIGADO), no PATCH sem
 *     `.default()` (senão um PATCH de outra chave a regrava — #1631) e nos
 *     defaults do produto;
 *  2. a leitura é literal: só `true` liga — `"sim"`, `1` e ausente ficam fora;
 *  3. a decisão do turno exige material E o modo `busca`: no `leitura_direta` o
 *     índice já entra em todo turno, e forçar consulta ali seria prometer o que
 *     o modo não faz;
 *  4. com a chave desligada, a busca NÃO é chamada — o caminho de hoje fica
 *     byte a byte;
 *  5. com a chave ligada e trechos, o bloco do turno leva o cabeçalho, a
 *     pergunta consultada, o material de cada trecho e a instrução de responder
 *     só com eles, com teto de trechos e de tamanho — corte DECLARADO;
 *  6. sem trecho e com a base fora do ar, o bloco diz o que aconteceu e proíbe
 *     inventar: falha de consulta não pode virar silêncio nem chute;
 *  7. a tela grava a chave pelo MESMO PATCH das outras guardas, volta ao valor
 *     gravado quando o PATCH falha, e no modo `leitura_direta` o controle fica
 *     desligado com a explicação (não há busca a forçar).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { useState } from "react";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AGENT_CONFIG_DEFAULTS,
  agentConfigPatchSchema,
  agentConfigSchema,
} from "@/lib/ai/guardrails-schema";
import { planejarConhecimentoDoTurno } from "@/lib/agent-engine/agent/modo-de-conhecimento";
import type { SearchKnowledgeResult } from "@/lib/agent-engine/agent/search-knowledge";

const { patch, sucesso, erroNaTela } = vi.hoisted(() => ({
  patch: vi.fn(),
  sucesso: vi.fn(),
  erroNaTela: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({ apiClient: { patch } }));
vi.mock("sonner", () => ({ toast: { success: sucesso, error: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: erroNaTela }));
// `t` devolve a chave: o que aparece no DOM é o português que a tela mostra.
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

import { BasesDoAgente } from "@/app/app/ai/agents/[id]/_components/BasesDoAgente";
import type { MaterialDoAcervo } from "@/app/app/ai/agents/[id]/_components/BasesDoAgente";

/** O módulo novo é importado por dentro dos casos: na main de hoje ele não existe. */
async function motor() {
  return await import("@/lib/agent-engine/agent/consulta-obrigatoria");
}

const PLANO_DE_BUSCA = planejarConhecimentoDoTurno({
  modo: "busca",
  knowledgeSourceIds: ["mat-1"],
  activeKbVersionId: null,
});

const PLANO_DE_LEITURA = planejarConhecimentoDoTurno({
  modo: "leitura_direta",
  knowledgeSourceIds: ["mat-1"],
  activeKbVersionId: null,
});

const COM_TRECHOS: SearchKnowledgeResult = {
  ok: true,
  results: [
    {
      chunk_id: "c1",
      knowledge_source_id: "mat-1",
      source_name: "Política de troca",
      content: "A troca pode ser feita em até 30 dias com a nota fiscal.",
      similarity: 0.91,
      metadata: null,
    },
    {
      chunk_id: "c2",
      knowledge_source_id: "mat-1",
      source_name: "Política de troca",
      content: "Sem nota fiscal, a troca é feita por crédito na loja.",
      similarity: 0.84,
      metadata: null,
    },
  ],
};

const AGENTE = "77777777-7777-4777-8777-777777777777";

const POLITICA: MaterialDoAcervo = {
  id: "mat-1",
  name: "Política de troca",
  source_type: "text",
  chunks_count: 4,
  last_index_status: "ready",
};

function bancadaDoMotor() {
  return {
    config: { consultar_base_sempre: true },
    plano: PLANO_DE_BUSCA,
    consulta: "posso trocar uma camiseta sem nota fiscal?",
    organizationId: "org-1",
    knowledgeSourceIds: ["mat-1"],
    kbVersionId: null,
    topK: 5,
    threshold: 0.4,
  };
}

describe("a chave `consultar_base_sempre` entra no config do agente", () => {
  it("o default do produto é DESLIGADO — a opção não muda o turno de quem não a escolheu", () => {
    const lido = agentConfigSchema.parse({});
    expect(
      lido.consultar_base_sempre,
      "o schema do config não conhece `consultar_base_sempre`: a chave é descartada e o motor nunca a lê",
    ).toBe(false);
    expect(
      AGENT_CONFIG_DEFAULTS.consultar_base_sempre,
      "`AGENT_CONFIG_DEFAULTS` não declara a chave: o agente criado pela tela nasce sem ela",
    ).toBe(false);
  });

  it("o config aceita a chave ligada", () => {
    const lido = agentConfigSchema.parse({ consultar_base_sempre: true });
    expect(lido.consultar_base_sempre).toBe(true);
  });

  it("o PATCH devolve SÓ a chave que veio — sem defaults de outros campos (#1631)", () => {
    const parcial = agentConfigPatchSchema.parse({ consultar_base_sempre: true });
    expect(
      parcial,
      "o schema do PATCH manteve `.default()` nesta chave: ligar a consulta obrigatória regravaria temperatura e RAG de todo agente",
    ).toEqual({ consultar_base_sempre: true });
  });

  it("a leitura é literal: só `true` liga", async () => {
    const { lerConsultaObrigatoria } = await motor();
    expect(lerConsultaObrigatoria({ consultar_base_sempre: true })).toBe(true);
    expect(
      lerConsultaObrigatoria({ consultar_base_sempre: "sim" }),
      "valor fora do tipo ligou a consulta: a direção da falha tem de ser desligado",
    ).toBe(false);
    expect(lerConsultaObrigatoria({ consultar_base_sempre: 1 })).toBe(false);
    expect(lerConsultaObrigatoria({})).toBe(false);
    expect(lerConsultaObrigatoria(null)).toBe(false);
  });
});

describe("a decisão do turno: material E modo `busca`", () => {
  it("com a chave ligada e o plano de busca, consulta antes de responder", async () => {
    const { deveConsultarAntesDeResponder } = await motor();
    expect(
      deveConsultarAntesDeResponder({
        config: { consultar_base_sempre: true },
        plano: PLANO_DE_BUSCA,
      }),
      "a chave ligada não chegou ao turno: o modelo continua decidindo sozinho se consulta",
    ).toBe(true);
  });

  it("no `leitura_direta` não há busca a forçar — o índice já entra em todo turno", async () => {
    const { deveConsultarAntesDeResponder } = await motor();
    expect(
      deveConsultarAntesDeResponder({
        config: { consultar_base_sempre: true },
        plano: PLANO_DE_LEITURA,
      }),
    ).toBe(false);
  });

  it("sem a chave, o turno é o de hoje", async () => {
    const { deveConsultarAntesDeResponder } = await motor();
    expect(deveConsultarAntesDeResponder({ config: {}, plano: PLANO_DE_BUSCA })).toBe(false);
  });

  it("sem material, não há o que consultar — o plano nem monta a busca", async () => {
    const { deveConsultarAntesDeResponder } = await motor();
    const semBase = planejarConhecimentoDoTurno({
      modo: "busca",
      knowledgeSourceIds: [],
      activeKbVersionId: null,
    });
    expect(semBase.montaBusca).toBe(false);
    expect(
      deveConsultarAntesDeResponder({
        config: { consultar_base_sempre: true },
        plano: semBase,
      }),
    ).toBe(false);
  });
});

describe("a consulta feita pelo código, antes do modelo", () => {
  it("chave desligada NÃO chama a busca — o caminho de hoje fica intocado", async () => {
    const { consultarAntesDeResponder } = await motor();
    const buscar = vi.fn();

    const saida = await consultarAntesDeResponder(
      { ...bancadaDoMotor(), config: {} },
      { pool: {} as never, buscar: buscar as unknown as never },
    );

    expect(saida).toBeNull();
    expect(
      buscar,
      "a busca foi chamada com a chave desligada: todo agente passaria a pagar uma consulta por turno",
    ).not.toHaveBeenCalled();
  });

  it("mensagem curta demais (ou vazia) não vira consulta", async () => {
    const { consultarAntesDeResponder } = await motor();
    const buscar = vi.fn();

    const saida = await consultarAntesDeResponder(
      { ...bancadaDoMotor(), consulta: " o " },
      { pool: {} as never, buscar: buscar as unknown as never },
    );

    expect(saida).toBeNull();
    expect(buscar).not.toHaveBeenCalled();
  });

  it("com trechos, o bloco leva o cabeçalho, a pergunta, o material e a instrução", async () => {
    const {
      CABECALHO_DA_CONSULTA_ANTES_DE_RESPONDER,
      INSTRUCAO_DA_CONSULTA_ANTES_DE_RESPONDER,
      consultarAntesDeResponder,
    } = await motor();
    // Dois parâmetros: `consultarAntesDeResponder` chama `buscar(pool, args)`,
    // e a prova inspeciona o SEGUNDO argumento (a régua de materiais/topK).
    const buscar = vi.fn(async (_pool: unknown, _args: unknown) => COM_TRECHOS);

    const saida = await consultarAntesDeResponder(bancadaDoMotor(), {
      pool: {} as never,
      buscar: buscar as unknown as never,
    });

    expect(saida, "com a chave ligada o turno tem de receber o bloco da consulta").not.toBeNull();
    const bloco = saida?.bloco ?? "";
    expect(bloco).toContain(CABECALHO_DA_CONSULTA_ANTES_DE_RESPONDER);
    expect(bloco).toContain(INSTRUCAO_DA_CONSULTA_ANTES_DE_RESPONDER);
    expect(bloco).toContain("posso trocar uma camiseta sem nota fiscal?");
    expect(bloco).toContain("A troca pode ser feita em até 30 dias com a nota fiscal.");
    expect(bloco).toContain("Política de troca");
    // A busca é a MESMA do turno: materiais do agente, topK e limiar do config.
    expect(buscar).toHaveBeenCalledTimes(1);
    expect(buscar.mock.calls[0]?.[1]).toMatchObject({
      organizationId: "org-1",
      knowledgeSourceIds: ["mat-1"],
      topK: 5,
      threshold: 0.4,
      query: "posso trocar uma camiseta sem nota fiscal?",
    });
  });

  it("o bloco respeita o teto de trechos e DECLARA o que ficou de fora", async () => {
    const { LIMITE_DE_TRECHOS, consultarAntesDeResponder } = await motor();
    const muitos: SearchKnowledgeResult = {
      ok: true,
      results: Array.from({ length: LIMITE_DE_TRECHOS + 2 }, (_, i) => ({
        chunk_id: `c${i}`,
        knowledge_source_id: "mat-1",
        source_name: "Política de troca",
        content: `trecho numero ${i}`,
        similarity: 0.9,
        metadata: null,
      })),
    };
    const buscar = vi.fn(async () => muitos);

    const saida = await consultarAntesDeResponder(bancadaDoMotor(), {
      pool: {} as never,
      buscar: buscar as unknown as never,
    });

    const bloco = saida?.bloco ?? "";
    expect(bloco).toContain(`trecho numero ${LIMITE_DE_TRECHOS - 1}`);
    expect(
      bloco,
      "o bloco passou do teto de trechos: a consulta obrigatória encheria o contexto de todo turno",
    ).not.toContain(`trecho numero ${LIMITE_DE_TRECHOS}`);
    expect(bloco, "o corte dos trechos foi silencioso: o modelo não sabe que ficou material de fora").toContain(
      "2 trechos",
    );
  });

  it("sem trecho, o bloco proíbe inventar e manda confirmar", async () => {
    const { FRASE_DA_CONSULTA_SEM_TRECHOS, consultarAntesDeResponder } = await motor();
    const buscar = vi.fn(async () => ({ ok: true, results: [] }) as SearchKnowledgeResult);

    const saida = await consultarAntesDeResponder(bancadaDoMotor(), {
      pool: {} as never,
      buscar: buscar as unknown as never,
    });

    expect(saida).not.toBeNull();
    expect(saida?.bloco).toContain(FRASE_DA_CONSULTA_SEM_TRECHOS);
  });

  it("base indisponível vira instrução, não turno perdido", async () => {
    const { FRASE_BASE_INDISPONIVEL, consultarAntesDeResponder } = await motor();
    const buscar = vi.fn(
      async () =>
        ({
          ok: false,
          error: { code: "knowledge_unavailable", message: "a base de conhecimento está indisponível agora" },
        }) as SearchKnowledgeResult,
    );

    const saida = await consultarAntesDeResponder(bancadaDoMotor(), {
      pool: {} as never,
      buscar: buscar as unknown as never,
    });

    expect(saida?.bloco, "a consulta falhou e o turno ficou sem instrução nenhuma").toContain(
      FRASE_BASE_INDISPONIVEL,
    );
    expect(saida?.bloco).toContain("a base de conhecimento está indisponível agora");
    expect(saida?.resultado.ok).toBe(false);
  });
});

function BancadaDaTela({
  modoInicial = "busca",
  consultaInicial,
  novo = false,
}: {
  modoInicial?: unknown;
  consultaInicial?: unknown;
  novo?: boolean;
}) {
  const [value, setValue] = useState<string[]>([POLITICA.id]);
  return (
    <BasesDoAgente
      materiais={[POLITICA]}
      value={value}
      onChange={setValue}
      agentId={novo ? undefined : AGENTE}
      modoInicial={modoInicial}
      consultaObrigatoriaInicial={consultaInicial}
    />
  );
}

function caixaDaConsulta(): HTMLInputElement {
  return screen.getByTestId("consulta-obrigatoria") as HTMLInputElement;
}

describe("o turno de verdade usa a decisão — não é peça de tela", () => {
  const turno = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");

  it("inbound-turn consulta a base com a mensagem do cliente e injeta o bloco no sufixo", () => {
    expect(
      turno,
      "o turno não chama `consultarAntesDeResponder`: a opção gravaria no banco e o modelo continuaria respondendo sem consultar",
    ).toContain("consultarAntesDeResponder(");
    expect(
      turno,
      "a consulta não leva a CONFIG do agente: a chave nunca chegaria ao turno",
    ).toContain("config: agentConfig?.config ?? null");
    expect(
      turno,
      "a consulta não leva a última mensagem do cliente: a busca sairia sem pergunta",
    ).toContain("consulta: textoDoClienteNaUltimaMensagem(effectiveContext.messages)");
    expect(
      turno,
      "o bloco da consulta obrigatória não chega ao prompt: a busca aconteceria e o modelo não veria os trechos",
    ).toContain("consultaObrigatoriaBlock,");
  });
});

describe("a opção na tela do agente", () => {
  beforeEach(() => {
    patch.mockResolvedValue({ data: {} });
  });
  afterEach(() => {
    cleanup();
    patch.mockReset();
    sucesso.mockReset();
    erroNaTela.mockReset();
  });

  it("o valor gravado no agente aparece marcado", () => {
    render(<BancadaDaTela consultaInicial={true} />);
    expect(caixaDaConsulta().checked).toBe(true);
  });

  it("marcar grava `consultar_base_sempre` no config do agente", async () => {
    render(<BancadaDaTela />);

    fireEvent.click(caixaDaConsulta());

    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    const [rota, corpo] = patch.mock.calls[0] as [string, { config: unknown }];
    expect(rota).toBe(`/api/v1/ai/agents/${AGENTE}`);
    expect(
      corpo,
      "a tela não gravou a chave: o motor continuaria decidindo sozinho se consulta",
    ).toEqual({ config: { consultar_base_sempre: true } });
    await waitFor(() => expect(sucesso).toHaveBeenCalled());
  });

  it("PATCH que falha devolve a caixa ao valor gravado e avisa", async () => {
    patch.mockRejectedValueOnce(new Error("500"));
    render(<BancadaDaTela />);

    fireEvent.click(caixaDaConsulta());

    await waitFor(() => expect(erroNaTela).toHaveBeenCalled());
    expect(
      caixaDaConsulta().checked,
      "a tela ficou dizendo uma consulta obrigatória que o banco não tem",
    ).toBe(false);
    expect(sucesso).not.toHaveBeenCalled();
  });

  it("no `leitura_direta` o controle fica desligado com a explicação", () => {
    render(<BancadaDaTela modoInicial="leitura_direta" />);

    expect(
      caixaDaConsulta().disabled,
      "a tela deixou ligar a consulta obrigatória no modo em que a busca nem existe",
    ).toBe(true);
    expect(document.body.textContent ?? "").toContain("já entra em toda mensagem");
  });

  it("controle positivo: agente NOVO (sem id) não oferece a opção — não há config para gravar", () => {
    render(<BancadaDaTela novo />);
    expect(screen.queryByTestId("consulta-obrigatoria")).toBeNull();
  });
});
