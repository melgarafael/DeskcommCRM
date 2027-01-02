/**
 * CONVERSA SEM PROPÓSITO — a trava que encerra o atendimento de quem só brinca.
 *
 * O que este arquivo vigia:
 *  - a contagem em `conversations.metadata` (janela de 24 h, negócio sem avanço,
 *    veredito que falhou não conta);
 *  - o gate na cadeia `before_send` (ausente = no-op, leitura falha = passa com
 *    registro, 2 vereditos = veto com o recado para o modelo);
 *  - o pós-veto: aviso na Central ANTES do silêncio, silêncio com HORIZONTE e
 *    nunca `'infinity'`, e a promessa de que nada aqui lança.
 */
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";

import type { GateContext } from "../guardrails/before-send";
import {
  CODIGO_DO_SEM_PROPOSITO,
  ESTAGIOS_COM_AVANCO,
  JANELA_DOS_VEREDITOS_HORAS,
  MOTIVO_DO_SILENCIO_POR_SEM_PROPOSITO,
  SILENCIO_DO_SEM_PROPOSITO_MINUTOS,
  SILENCIO_DO_SEM_PROPOSITO_MINUTOS_MAXIMO,
  TITULO_DO_AVISO_DO_SEM_PROPOSITO,
  VEREDITOS_PARA_ENCERRAR,
  avisarEquipeDoSemProposito,
  carregarSemPropositoDaConversa,
  contarVeredito,
  lerEstadoSemProposito,
  registrarVereditoSemProposito,
  semPropositoGate,
  silenciarConversaPorSemProposito,
  vereditoConta,
  vereditosNaJanela,
} from "./conversa-sem-proposito";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "22222222-2222-4222-8222-222222222222";
const AGORA = new Date("2026-12-30T12:00:00.000Z");

function loggerFalso() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

/** Banco falso que guarda `conversations.metadata` e registra as consultas. */
function bancoFalso(opcoes: { quebrado?: boolean; metadata?: unknown; linha?: boolean } = {}) {
  const estado = { metadata: opcoes.metadata ?? {} };
  const consultas: { sql: string; params: unknown[] }[] = [];
  const db = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      consultas.push({ sql, params });
      if (opcoes.quebrado === true) throw new Error("connection terminated");
      if (sql.trimStart().startsWith("select metadata")) {
        return { rows: opcoes.linha === false ? [] : [{ metadata: estado.metadata }] };
      }
      if (sql.includes("jsonb_build_object('sem_proposito'")) {
        estado.metadata = { ...(estado.metadata as object), sem_proposito: JSON.parse(String(params[2])) };
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("bot_silenced_until")) {
        return { rows: [{ id: CONVERSA }] };
      }
      if (sql.includes("agent_inbox_items")) {
        return { rows: [{ id: "aviso-1" }] };
      }
      return { rows: [] };
    }),
  } as unknown as Pick<pg.Pool, "query">;
  return { db, consultas, estado };
}

describe("ler o estado do metadata tolera jsonb torto", () => {
  it("ausente → zero e sem data", () => {
    expect(lerEstadoSemProposito(null)).toEqual({ vereditos: 0, ultimo_em: null });
    expect(lerEstadoSemProposito({})).toEqual({ vereditos: 0, ultimo_em: null });
  });

  it("número inválido vira zero e data ilegível vira null — metadata à mão não arma o silêncio", () => {
    expect(
      lerEstadoSemProposito({ sem_proposito: { vereditos: "dois", ultimo_em: "ontem" } }),
    ).toEqual({ vereditos: 0, ultimo_em: null });
    expect(lerEstadoSemProposito({ sem_proposito: { vereditos: -3, ultimo_em: 42 } })).toEqual({
      vereditos: 0,
      ultimo_em: null,
    });
  });

  it("lê o que o próprio módulo grava", () => {
    expect(
      lerEstadoSemProposito({ sem_proposito: { vereditos: 2, ultimo_em: AGORA.toISOString() } }),
    ).toEqual({ vereditos: 2, ultimo_em: AGORA.toISOString() });
  });
});

describe("a janela de 24 h é medida do ÚLTIMO veredito", () => {
  const dentro = { vereditos: 1, ultimo_em: "2026-12-30T10:00:00.000Z" };
  const fora = {
    vereditos: 1,
    ultimo_em: new Date(AGORA.getTime() - (JANELA_DOS_VEREDITOS_HORAS + 1) * 3_600_000).toISOString(),
  };

  it("dentro da janela, o veredito vale", () => {
    expect(vereditosNaJanela(dentro, AGORA)).toBe(1);
  });

  it("expirado, a contagem recomeça", () => {
    expect(vereditosNaJanela(fora, AGORA)).toBe(0);
    expect(contarVeredito(fora, AGORA)).toEqual({ vereditos: 1, ultimo_em: AGORA.toISOString() });
  });

  it("soma quando está dentro da janela", () => {
    expect(contarVeredito(dentro, AGORA)).toEqual({
      vereditos: 2,
      ultimo_em: AGORA.toISOString(),
    });
  });
});

describe("quem NÃO conta para o silêncio", () => {
  it("nível high em negócio sem avanço conta", () => {
    expect(vereditoConta({ level: "high", estagio: "new" })).toBe(true);
    expect(vereditoConta({ level: "high", estagio: "contacted" })).toBe(true);
    expect(vereditoConta({ level: "high", estagio: "qualifying" })).toBe(true);
    expect(vereditoConta({ level: "high", estagio: null })).toBe(true);
  });

  it("nível low e veredito que falhou não contam", () => {
    expect(vereditoConta({ level: "low", estagio: "new" })).toBe(false);
    expect(vereditoConta({ level: "none", estagio: "new" })).toBe(false);
    expect(vereditoConta({ level: "high", falhou: true, estagio: "new" })).toBe(false);
  });

  it("negócio que já avançou no funil não conta — prova de que é cliente", () => {
    for (const estagio of ESTAGIOS_COM_AVANCO) {
      expect(vereditoConta({ level: "high", estagio }), estagio).toBe(false);
    }
  });
});

describe("registrar o veredito na conversa", () => {
  const registrar = (
    db: Pick<pg.Pool, "query">,
    extra: Partial<Parameters<typeof registrarVereditoSemProposito>[1]> = {},
  ) =>
    registrarVereditoSemProposito(db, {
      organizationId: ORG,
      conversationId: CONVERSA,
      level: "high",
      estagio: "new",
      now: AGORA,
      ...extra,
    });

  it("o primeiro veredito grava 1 e não encerra; o segundo encerra", async () => {
    const b = bancoFalso();
    expect(await registrar(b.db)).toEqual({ vereditos: 1, encerrar: false });
    expect(await registrar(b.db)).toEqual({ vereditos: VEREDITOS_PARA_ENCERRAR, encerrar: true });
    expect(lerEstadoSemProposito(b.estado.metadata)).toEqual({
      vereditos: 2,
      ultimo_em: AGORA.toISOString(),
    });
  });

  it("preserva as outras chaves do metadata (campanha, marcas de derivação)", async () => {
    const b = bancoFalso({ metadata: { prospecting_campaign_id: "camp-1" } });
    await registrar(b.db);
    expect(b.estado.metadata).toMatchObject({ prospecting_campaign_id: "camp-1" });
  });

  it("veredito lower/que falhou/negócio avançado não toca no banco", async () => {
    const b = bancoFalso();
    expect(await registrar(b.db, { level: "low" })).toEqual({ vereditos: 0, encerrar: false });
    expect(await registrar(b.db, { falhou: true })).toEqual({ vereditos: 0, encerrar: false });
    expect(await registrar(b.db, { estagio: "qualified" })).toEqual({
      vereditos: 0,
      encerrar: false,
    });
    expect(b.consultas).toHaveLength(0);
  });

  it("banco quebrado não lança — registra e devolve o neutro", async () => {
    const log = loggerFalso();
    expect(await registrar(bancoFalso({ quebrado: true }).db, { log })).toEqual({
      vereditos: 0,
      encerrar: false,
    });
    expect(log.warn).toHaveBeenCalled();
  });
});

describe("a leitura do gate é fail-open com registro", () => {
  it("conta os vereditos dentro da janela", async () => {
    const b = bancoFalso({
      metadata: { sem_proposito: { vereditos: 2, ultimo_em: AGORA.toISOString() } },
    });
    expect(
      await carregarSemPropositoDaConversa(b.db, {
        organizationId: ORG,
        conversationId: CONVERSA,
        now: AGORA,
      }),
    ).toEqual({ vereditos: 2 });
  });

  it("conversa que não existe devolve null (não confundir com zero)", async () => {
    const b = bancoFalso({ linha: false });
    expect(
      await carregarSemPropositoDaConversa(b.db, {
        organizationId: ORG,
        conversationId: CONVERSA,
        now: AGORA,
      }),
    ).toEqual({ vereditos: null });
  });

  it("banco quebrado devolve null e avisa — o gate passa com nao_conferido", async () => {
    const log = loggerFalso();
    expect(
      await carregarSemPropositoDaConversa(bancoFalso({ quebrado: true }).db, {
        organizationId: ORG,
        conversationId: CONVERSA,
        now: AGORA,
        log,
      }),
    ).toEqual({ vereditos: null });
    expect(log.warn).toHaveBeenCalled();
  });
});

describe("o gate", () => {
  const ctx = (semProposito: GateContext["semProposito"]) =>
    ({ semProposito }) as unknown as GateContext;

  it("não armado (ausente) é no-op", () => {
    expect(semPropositoGate.evaluate(ctx(undefined))).toEqual({ pass: true });
  });

  it("leitura falha passa com skipped e registro", () => {
    expect(semPropositoGate.evaluate(ctx({ vereditos: null }))).toEqual({
      pass: true,
      skipped: "nao_conferido",
    });
  });

  it("abaixo do limiar passa", () => {
    expect(semPropositoGate.evaluate(ctx({ vereditos: 1 }))).toEqual({ pass: true });
  });

  it("no limiar veta com o recado que NÃO abre porta para ferramenta de passagem", () => {
    const v = semPropositoGate.evaluate(ctx({ vereditos: VEREDITOS_PARA_ENCERRAR }));
    expect(v.pass).toBe(false);
    if (v.pass) return;
    expect(v.code).toBe(CODIGO_DO_SEM_PROPOSITO);
    expect(v.detail).toEqual({
      vereditos: VEREDITOS_PARA_ENCERRAR,
      vereditos_para_encerrar: VEREDITOS_PARA_ENCERRAR,
    });
    // A lição do #5924 no teto: o texto não pode mandar "passar para uma pessoa",
    // senão o modelo chama handoff e grava silêncio infinito.
    expect(v.reason).toMatch(/não reescreva/i);
    expect(v.reason).toMatch(/sem chamar nenhuma ferramenta/i);
    expect(v.reason).not.toMatch(/passe a conversa|passar para uma pessoa/i);
  });
});

describe("o silêncio é temporário e reversível", () => {
  const silenciar = (db: Pick<pg.Pool, "query">, minutos?: number) =>
    silenciarConversaPorSemProposito(db, {
      organizationId: ORG,
      conversationId: CONVERSA,
      ...(minutos !== undefined ? { minutos } : {}),
    });

  it("grava horizonte (make_interval), o motivo próprio e nunca 'infinity'", async () => {
    const b = bancoFalso();
    expect(await silenciar(b.db)).toBe(true);
    const { sql, params } = b.consultas[0]!;
    expect(sql).toMatch(/make_interval/);
    expect(sql).not.toMatch(/infinity/i);
    expect(params[2]).toBe(SILENCIO_DO_SEM_PROPOSITO_MINUTOS);
    expect(params[3]).toBe(MOTIVO_DO_SILENCIO_POR_SEM_PROPOSITO);
  });

  it("o teto de sanidade é 24 h — acima disso é 'infinity' disfarçado", async () => {
    const b = bancoFalso();
    await silenciar(b.db, 999_999);
    expect(b.consultas[0]!.params[2]).toBe(SILENCIO_DO_SEM_PROPOSITO_MINUTOS_MAXIMO);
  });

  it("zero minuto desliga o silêncio (o veto e o aviso continuam)", async () => {
    const b = bancoFalso();
    expect(await silenciar(b.db, 0)).toBe(false);
    expect(b.consultas).toHaveLength(0);
  });

  it("banco quebrado não lança", async () => {
    const log = loggerFalso();
    expect(await silenciar(bancoFalso({ quebrado: true }).db)).toBe(false);
    expect(log.warn).not.toHaveBeenCalled(); // o log é do chamador; aqui o warn é interno:
    await silenciarConversaPorSemProposito(bancoFalso({ quebrado: true }).db, {
      organizationId: ORG,
      conversationId: CONVERSA,
      log,
    });
    expect(log.warn).toHaveBeenCalled();
  });
});

describe("o aviso na Central", () => {
  it("grava 'other' com ref na conversa, título fixo e dedupe por kind+ref+título", async () => {
    const b = bancoFalso();
    await avisarEquipeDoSemProposito(b.db, { organizationId: ORG, conversationId: CONVERSA });
    const { sql, params } = b.consultas[0]!;
    expect(sql).toMatch(/insert into agent_inbox_items/);
    expect(params[0]).toBe(ORG);
    expect(params[1]).toBe("other");
    expect(params[3]).toBe(TITULO_DO_AVISO_DO_SEM_PROPOSITO);
    expect(params[5]).toBe("conversation");
    expect(params[6]).toBe(CONVERSA);
    expect(params.slice(7)).toEqual([true, true]); // kind_ref_e_titulo
  });

  it("banco quebrado não lança — o veto já aconteceu", async () => {
    const log = loggerFalso();
    await expect(
      avisarEquipeDoSemProposito(bancoFalso({ quebrado: true }).db, {
        organizationId: ORG,
        conversationId: CONVERSA,
        log,
      }),
    ).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalled();
  });
});
