/**
 * O DEGRAU DO HAIKU 5.5 NOS CHAMADORES DE CUSTO (#5239, letra b).
 *
 * A regra mora num lugar só (`lib/ai/custo-escalonado.ts`) e o runtime nativo e o
 * seam do agente já a aplicam por passo (#5241, #5513). O que faltava era a outra
 * metade: as rotas ANTIGAS, que precificam UMA requisição com `costCents` e
 * gravavam o número sem o fator — a tela de Uso e o teto liam abaixo do que a
 * conta cobra.
 *
 * Aqui cada caso fala com a função de registro de um chamador (o caminho que
 * grava em `llm_calls`), com um banco de mentira, e compara o `cost_cents`
 * escrito com o preço de tabela:
 *
 *   - 100.000 tokens de entrada: o valor é EXATAMENTE o de antes (o degrau não
 *     pode mexer em quem está no limite);
 *   - 100.001: o valor é 5× — a chamada inteira, como a Anthropic cobra.
 *
 * O que NÃO se inventa aqui é contagem de passos: esses chamadores não têm laço
 * de ferramentas, o `usage` que recebem é o de UMA resposta, e por isso a entrada
 * da requisição é a própria `tokensDeEntrada`.
 */
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";

import { registrarDecisaoDoRoteador } from "@/lib/agent-engine/agent/router-decision-log";
import { costCents, costCentsComDegrau } from "@/lib/agent-engine/edge/llm/pricing";
import { centsComDegrau } from "@/lib/ai/custo-escalonado";
import { registrarFollowupDoJev } from "@/lib/ai/decisao/followup";
import { registrarManipulacaoDoJev } from "@/lib/ai/decisao/manipulacao";
import { registrarRoteadorDoJev } from "@/lib/ai/decisao/roteador";
import { registrarUrgenciaDoJev } from "@/lib/ai/decisao/urgencia";

const MODELO = "claude-haiku-5-5";
const ORG = "11111111-1111-4111-8111-111111111111";
const SAIDA = 1_000;

/** Preço de tabela da chamada, SEM o degrau — a régua contra a qual se compara. */
const semDegrau = (entrada: number) =>
  costCents(MODELO, {
    inputTokens: entrada,
    outputTokens: SAIDA,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }) as number;

/** Banco de mentira: guarda a última consulta (SQL + parâmetros). */
function poolFalso() {
  const consultas: Array<{ sql: string; params: unknown[] }> = [];
  const pool = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      consultas.push({ sql, params });
      return { rows: [] };
    }),
  } as unknown as pg.Pool;
  return { pool, consultas };
}

describe("centsComDegrau — a porta do centavo de UMA requisição", () => {
  it("preço desconhecido continua null: não vira 0 nem 5× de nada", () => {
    expect(centsComDegrau(null, MODELO, 100_001)).toBeNull();
  });

  it("até 100 mil tokens de entrada o valor não muda (o limite é 'acima de')", () => {
    expect(centsComDegrau(1.05, MODELO, 100_000)).toBe(1.05);
    expect(centsComDegrau(1.05, MODELO, 99_999)).toBe(1.05);
  });

  it("acima de 100 mil, o Haiku 5.5 sai 5× — nas três grafias do id", () => {
    for (const model of ["claude-haiku-5-5", "claude-haiku-5.5", "anthropic/claude-haiku-5.5:beta"]) {
      expect(centsComDegrau(1.05, model, 100_001), model).toBeCloseTo(5.25, 10);
    }
  });

  it("modelo que não é Haiku 5.5 não multiplica (o Haiku 4.5 não tem essa faixa)", () => {
    expect(centsComDegrau(1.05, "claude-haiku-4-5", 100_001)).toBe(1.05);
    expect(centsComDegrau(1.05, "anthropic/claude-haiku-4-5", 100_001)).toBe(1.05);
  });
});

describe("costCentsComDegrau — o mesmo preço de costCents, com o fator", () => {
  it("no limite, é idêntico ao costCents de antes (prova de que o valor não mudou)", () => {
    const uso = { inputTokens: 100_000, outputTokens: SAIDA, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(costCentsComDegrau(MODELO, uso)).toBe(costCents(MODELO, uso));
  });

  it("um token acima do limite, a chamada inteira custa 5×", () => {
    const uso = { inputTokens: 100_001, outputTokens: SAIDA, cacheReadTokens: 0, cacheWriteTokens: 0 };
    // (100.001 × 10 + 1.000 × 50) / 1.000.000 = 1,05001¢ × 5 = 5,25005¢.
    expect(costCentsComDegrau(MODELO, uso)).toBeCloseTo(5.25005, 10);
    expect(centsComDegrau(semDegrau(100_001), MODELO, 100_001)).toBeCloseTo(5.25005, 10);
  });
});

describe("os chamadores gravam o custo COM o degrau", () => {
  const jev = (entrada: number) => ({
    estado: "observando" as const,
    veredito: { intentName: "financiar", confidence: 0.9 },
    confianca: 0.9,
    modelo: MODELO,
    tokensDeEntrada: entrada,
    tokensDeSaida: SAIDA,
    latenciaMs: 120,
  });

  it("roteador do Jev (`registrarRoteadorDoJev`)", async () => {
    for (const [entrada, fator] of [[100_000, 1], [100_001, 5]] as const) {
      const { pool, consultas } = poolFalso();
      await registrarRoteadorDoJev(pool, {
        organizationId: ORG,
        contactId: null,
        jobId: null,
        jev: jev(entrada),
        decidiu: false,
        observacao: null,
      });
      expect(consultas).toHaveLength(1);
      expect(consultas[0]!.params[6]).toBeCloseTo(semDegrau(entrada) * fator, 10);
    }
  });

  it("log da decisão do roteador (`registrarDecisaoDoRoteador`)", async () => {
    for (const [entrada, fator] of [[100_000, 1], [100_001, 5]] as const) {
      const { pool, consultas } = poolFalso();
      await registrarDecisaoDoRoteador(pool, {
        organizationId: ORG,
        routerId: "router-1",
        conversationId: "conversa-1",
        messageId: "mensagem-1",
        jobId: "job-1",
        modo: "jev_sob_demanda",
        contextMessageCount: 3,
        origem: "jev",
        motivoReserva: null,
        intentJev: "financiar",
        intentTradicional: null,
        jev: jev(entrada),
        jevSolicitado: true,
        chamouTradicional: false,
        resultado: { routerId: "router-1", intentName: "financiar", confidence: 0.9, config: null, outcome: "classified" },
        tempoTotalMs: 200,
      });
      expect(consultas).toHaveLength(1);
      // $16 = custo_jev_cents (1-based); o array é 0-based.
      expect(consultas[0]!.params[15]).toBeCloseTo(semDegrau(entrada) * fator, 10);
    }
  });

  it("follow-up (`registrarFollowupDoJev`)", async () => {
    for (const [entrada, fator] of [[100_000, 1], [100_001, 5]] as const) {
      const { pool, consultas } = poolFalso();
      const e = jev(entrada);
      await registrarFollowupDoJev(
        pool,
        { organizationId: ORG, contactId: "contato-1", jobId: "job-1", conversationId: "conversa-1" },
        {
          estado: "observando",
          classe: "quer",
          probabilidade: 0.91,
          confianca: 0.8,
          modelo: e.modelo,
          tokensDeEntrada: e.tokensDeEntrada,
          tokensDeSaida: e.tokensDeSaida,
          latenciaMs: e.latenciaMs,
          messageId: "mensagem-1",
        },
        "quer",
      );
      expect(consultas).toHaveLength(1);
      expect(consultas[0]!.params[6]).toBeCloseTo(semDegrau(entrada) * fator, 10);
    }
  });

  it("manipulação (`registrarManipulacaoDoJev`)", async () => {
    for (const [entrada, fator] of [[100_000, 1], [100_001, 5]] as const) {
      const { pool, consultas } = poolFalso();
      await registrarManipulacaoDoJev(pool, {
        organizationId: ORG,
        contactId: null,
        conversationId: "conversa-1",
        messageId: "mensagem-1",
        jobId: "job-1",
        jev: {
          estado: "observando",
          nivel: "low",
          probabilidade: 0.8,
          confianca: 0.7,
          modelo: MODELO,
          tokensDeEntrada: entrada,
          tokensDeSaida: SAIDA,
          latenciaMs: 90,
        },
        nivelDaIa: "low",
        nivelFinal: "low",
      });
      expect(consultas).toHaveLength(1);
      // $17 = cost_cents (1-based).
      expect(consultas[0]!.params[16]).toBeCloseTo(semDegrau(entrada) * fator, 10);
    }
  });

  it("urgência (`registrarUrgenciaDoJev`)", async () => {
    for (const [entrada, fator] of [[100_000, 1], [100_001, 5]] as const) {
      const { pool, consultas } = poolFalso();
      await registrarUrgenciaDoJev(pool, {
        organizationId: ORG,
        contactId: null,
        conversationId: "conversa-1",
        messageId: "mensagem-1",
        jobId: "job-1",
        urgencia: {
          estado: "observando",
          risco_agora: 0.9,
          hipotetico: 0.1,
          percebeu: true,
          modelo: MODELO,
          tokensDeEntrada: entrada,
          tokensDeSaida: SAIDA,
          latenciaMs: 70,
        },
      });
      expect(consultas).toHaveLength(1);
      // $16 = cost_cents (1-based).
      expect(consultas[0]!.params[15]).toBeCloseTo(semDegrau(entrada) * fator, 10);
    }
  });
});
