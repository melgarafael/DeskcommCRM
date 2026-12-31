/**
 * A ASSINATURA QUE ESTOUROU O LIMITE NÃO DEIXA O CLIENTE NO VÁCUO (#3371).
 *
 * ## O defeito, medido em produção
 *
 * Em 23/10/2026 o provedor `openai-assinatura` (ChatGPT por assinatura) devolveu
 * a janela de uso estourada como **HTTP 400** — o mesmo status de um payload
 * malformado —, com o corpo:
 *
 *   "The ChatGPT user has reached their Subscription Sharing usage limit. Ask
 *    the user to try again after their usage limit resets or use an API key
 *    instead."
 *
 * A classificação só olhava o status: 429/402 → `limite_de_uso`; 400 → "erro
 * nosso". Sem reserva, o turno morria em silêncio — nenhuma resposta ao cliente
 * e nenhuma pessoa avisada, por ~30 minutos, até alguém trocar o provedor à mão.
 *
 * ## O que este arquivo prova, e em que camadas
 *
 *   1. **O corpo chega ao classificador.** `normalizarErro` é o seam por onde a
 *      falha do provedor vira `{http_status, error_message}`, e é esse par que
 *      `decidirQuedaDoProvedor` recebe. Medir os dois juntos é o que separa "a
 *      regra existe" de "a regra recebe o texto" — o defeito do #3371 foi o
 *      segundo, e um teste só da função pura não o pegaria.
 *   2. **A decisão é `passar_para_humano`** quando não há chave de reserva.
 *   3. **A decisão é EXECUTADA.** Até aqui `passar_para_humano` era só um valor
 *      que ninguém lia: `run-model-call` relançava o erro e o worker descartava o
 *      job. A escolta do turno (`comHandoffSeAAssinaturaCair`) é quem grava
 *      `force_human`, devolve a conversa à fila humana, cancela os follow-ups,
 *      abre o item na Central e escreve a linha da passagem.
 *
 * O caminho feliz e o erro que NÃO é da assinatura têm controle negativo: sem
 * eles, uma escolta que passasse a conversa para humano em QUALQUER falha (um
 * 500 do provedor, que volta sozinho) ficaria verde aqui.
 */
import { describe, expect, it, vi } from "vitest";

import {
  PROVEDOR_POR_ASSINATURA,
  classificarFalhaDaAssinatura,
  decidirQuedaDoProvedor,
} from "@/lib/ai/pontos/reserva-da-assinatura";
import {
  LlmAssinaturaSemReservaError,
  normalizarErro,
} from "@/lib/agent-engine/edge/llm/run-model-call";
import {
  HANDOFF_REASON_ASSINATURA,
  RESUMO_DO_HANDOFF_POR_ASSINATURA,
  TITULO_DO_HANDOFF_POR_ASSINATURA,
  comHandoffSeAAssinaturaCair,
} from "@/lib/agent-engine/agent/inbound-turn";
import type { DesfechoDoAviso } from "@/lib/agent-engine/agent/aviso-de-escalacao";
import { montarBriefingDaPassagem } from "@/lib/escalacao/briefing-da-passagem";

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";

/** O corpo EXATO do incidente — sem parafrasear. */
const CORPO_DO_INCIDENTE =
  "The ChatGPT user has reached their Subscription Sharing usage limit. " +
  "Ask the user to try again after their usage limit resets or use an API key instead.";

/** O erro como o SDK entrega: `Error` com o corpo na mensagem e o status no objeto. */
function erroDoProvedor(corpo: string, status: number): Error {
  return Object.assign(new Error(corpo), { statusCode: status });
}

function poolFalso() {
  const chamadas: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    chamadas.push({ sql, params });
    return { rows: [], rowCount: 0 };
  });
  return { pool: { query } as never, chamadas };
}

function logFalso() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
}

function avisoEspiao(motivoEsperado?: string) {
  return vi.fn(async (motivo: string): Promise<DesfechoDoAviso> => {
    if (motivoEsperado !== undefined) expect(motivo).toBe(motivoEsperado);
    return { avisado: true };
  });
}

function contexto(pool: unknown, log: unknown, avisarLead = avisoEspiao()) {
  return {
    pool: pool as never,
    tenantId: ORG,
    leadId: LEAD,
    conversationId: CONVERSA,
    // Resolvido SÓ no caminho de erro, e SEM chamar modelo: o motivo do desvio é
    // justamente a IA que não responde.
    briefingDoCheckpoint: async () =>
      montarBriefingDaPassagem({
        checkpoint: {
          commitments: ["enviar orçamento"],
          objections: [],
          next_action: "ligar amanhã",
          rolling_summary: "",
        },
      }),
    avisarLead,
    log: log as never,
  };
}

describe("o 400 de limite da assinatura chega classificado até a decisão", () => {
  it("o corpo do incidente sobrevive a `normalizarErro` — é ele que o classificador lê", () => {
    const erro = normalizarErro(erroDoProvedor(CORPO_DO_INCIDENTE, 400));
    expect(erro.http_status).toBe(400);
    // Truncado em 500 e redigido, mas a FRASE que decide está inteira.
    expect(erro.error_message).toContain("Subscription Sharing usage limit");
  });

  it("sem chave de reserva, 400 + a mensagem do incidente = passar para humano", () => {
    const erro = normalizarErro(erroDoProvedor(CORPO_DO_INCIDENTE, 400));
    const decisao = decidirQuedaDoProvedor({
      provider: PROVEDOR_POR_ASSINATURA,
      status: erro.http_status,
      detalhe: erro.error_message,
      temChaveDeReserva: false,
    });
    expect(decisao).toEqual({ acao: "passar_para_humano", motivo: "limite_de_uso" });
  });

  it("com chave de reserva, o MESMO 400 cai para a chave da OpenAI — a reserva é tentada", () => {
    const erro = normalizarErro(erroDoProvedor(CORPO_DO_INCIDENTE, 400));
    const decisao = decidirQuedaDoProvedor({
      provider: PROVEDOR_POR_ASSINATURA,
      status: erro.http_status,
      detalhe: erro.error_message,
      temChaveDeReserva: true,
    });
    expect(decisao).toMatchObject({ acao: "tentar_reserva", provedorDeReserva: "openai" });
  });

  it("400 de prompt inválido continua 'erro nosso' — a reserva NÃO é gasta com ele", () => {
    const erro = normalizarErro(
      erroDoProvedor("invalid prompt: maximum context length exceeded", 400),
    );
    expect(classificarFalhaDaAssinatura(erro.http_status, erro.error_message)).toBe(
      "erro_de_pedido",
    );
  });
});

describe("a escolta da assinatura — a decisão que vira gente atendendo", () => {
  it("caminho feliz: devolve o valor e não escreve nada no banco", async () => {
    const { pool, chamadas } = poolFalso();
    const avisarLead = avisoEspiao();
    const devolvido = await comHandoffSeAAssinaturaCair(
      contexto(pool, logFalso(), avisarLead),
      async () => "turno ok",
    );
    expect(devolvido).toBe("turno ok");
    expect(chamadas, "handoff disparado num turno que deu certo").toEqual([]);
    expect(avisarLead, "o cliente foi avisado num turno que deu certo").not.toHaveBeenCalled();
  });

  it("erro que NÃO é da assinatura passa direto — sem handoff, sem engolir", async () => {
    const { pool, chamadas } = poolFalso();
    const outro = new Error("provedor fora do ar");
    await expect(
      comHandoffSeAAssinaturaCair(contexto(pool, logFalso()), async () => {
        throw outro;
      }),
    ).rejects.toBe(outro);
    expect(
      chamadas,
      "um 500 do provedor não pode empurrar a conversa para a fila humana: ele volta sozinho",
    ).toEqual([]);
  });

  it("assinatura sem reserva: o cliente ganha uma pessoa, e a Central explica o porquê", async () => {
    const { pool, chamadas } = poolFalso();
    const erro = new LlmAssinaturaSemReservaError(
      "limite_de_uso",
      erroDoProvedor(CORPO_DO_INCIDENTE, 400),
    );
    const avisarLead = avisoEspiao("outro");

    await expect(
      comHandoffSeAAssinaturaCair(contexto(pool, logFalso(), avisarLead), async () => {
        throw erro;
      }),
    ).rejects.toBe(erro);

    const sqls = chamadas.map((c) => c.sql.replace(/\s+/gu, " ").trim());

    // (a) o contato trava no humano
    const forceHuman = chamadas.find((c) => c.sql.includes("set force_human = true"));
    expect(forceHuman, `nenhum update de force_human. SQLs: ${sqls.join(" | ")}`).toBeDefined();
    expect(forceHuman?.params).toEqual([ORG, LEAD]);

    // (b) a conversa volta para a fila humana, com o motivo desta causa
    const conversa = chamadas.find((c) => c.sql.includes("update conversations"));
    expect(conversa).toBeDefined();
    expect(conversa?.sql).toContain("'ai_handling' then 'pending'");
    expect(conversa?.params?.[0]).toBe(ORG);
    expect(conversa?.params?.[1]).toBe(CONVERSA);
    expect(conversa?.params).toContain(HANDOFF_REASON_ASSINATURA);

    // (c) follow-up não dispara depois da passagem
    const crons = chamadas.find((c) => c.sql.includes("update cron_jobs"));
    expect(crons?.params).toEqual([ORG, LEAD]);

    // (d) a Central recebe o item, com o título desta causa
    const inbox = chamadas.find((c) => c.sql.includes("agent_inbox_items"));
    expect(inbox, "handoff sem item na Central é passagem que ninguém vê").toBeDefined();
    expect(inbox?.params).toContain(TITULO_DO_HANDOFF_POR_ASSINATURA);

    // (e) a linha de FATO, com o vocabulário que a tela traduz
    const passagem = chamadas.find((c) => c.sql.includes("insert into passagens_de_atendimento"));
    expect(passagem, "a passagem por assinatura indisponível não virou registro").toBeDefined();
    expect(passagem?.params).toContain("assinatura_sem_reserva");
    expect(passagem?.params).toContain("assinatura_indisponivel");

    // (f) o cliente foi avisado por uma frase genérica e honesta — não pela do
    // teto de gasto, que diria um motivo que não aconteceu.
    expect(avisarLead).toHaveBeenCalledTimes(1);
  });

  it("o aviso ao cliente que falha NÃO impede a passagem", async () => {
    const { pool, chamadas } = poolFalso();
    const erro = new LlmAssinaturaSemReservaError(
      "limite_de_uso",
      erroDoProvedor(CORPO_DO_INCIDENTE, 400),
    );
    const avisarLead = vi.fn(async () => {
      throw new Error("canal fora do ar");
    });

    await expect(
      comHandoffSeAAssinaturaCair(contexto(pool, logFalso(), avisarLead as never), async () => {
        throw erro;
      }),
    ).rejects.toBe(erro);

    const forceHuman = chamadas.find((c) => c.sql.includes("set force_human = true"));
    expect(forceHuman, "o cliente perdeu o aviso E o atendente").toBeDefined();
  });

  it("o resumo que a pessoa lê diz o que aconteceu, e não pede um pedido que não houve", () => {
    expect(RESUMO_DO_HANDOFF_POR_ASSINATURA).toContain("assinatura");
    expect(RESUMO_DO_HANDOFF_POR_ASSINATURA).toContain("NÃO pediu");
    expect(TITULO_DO_HANDOFF_POR_ASSINATURA).toContain("assumir a conversa");
  });
});
