/**
 * #5525 — a fala retida do modelo sai com as MESMAS travas de conteúdo do turno.
 *
 * A fala que o `casePromiseGate` reteve volta ao cliente pela cadeia do aviso de
 * escalação (`avisarLeadDaEscalacao({ corpo })`). Ela é texto do MODELO, então as
 * travas de conteúdo que o `send_message` aplica valem para ela também — e a cadeia
 * do aviso, que desarma a restrição comercial para o texto NOSSO, não pode desarmá-la
 * para o dele.
 *
 * Cadeia REAL (`runBeforeSend`), recortada aos gates de conteúdo: os de janela, ritmo
 * e LGPD precisam de banco e não decidem nada aqui.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as BeforeSend from "@/lib/agent-engine/guardrails/before-send";

vi.mock("@/lib/agent-engine/guardrails/before-send", async (original) => {
  const real = await original<typeof BeforeSend>();
  return {
    ...real,
    runBeforeSend: (args: Parameters<typeof real.runBeforeSend>[0]) =>
      real.runBeforeSend({
        ...args,
        rng: () => 0,
        sleep: async () => {},
        gates: [real.casePromiseGate, real.internalVocabularyGate, real.commercialRestrictionGate],
      }),
  };
});

import { avisarLeadDaEscalacao, type TravasDoCorpoDoModelo } from "@/lib/agent-engine/agent/aviso-de-escalacao";

const ids = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  leadId: "00000000-0000-4000-8000-000000000002",
  conversationId: "00000000-0000-4000-8000-000000000003",
  channelSessionId: "00000000-0000-4000-8000-000000000004",
  jobId: "00000000-0000-4000-8000-000000000005",
};

function poolFalso() {
  const client = { query: vi.fn(async () => ({ rows: [] as unknown[] })), release: vi.fn() };
  return { connect: vi.fn(async () => client), query: vi.fn(async () => ({ rows: [] as unknown[] })) } as never;
}

const send = vi.fn(async () => ({ kind: "sent" as const, idempotencyKey: "k", messageId: "m" }));

/** As travas como o turno as monta para uma organização com restrição comercial ligada. */
const TRAVAS_DO_TURNO: TravasDoCorpoDoModelo = {
  enforceInternalVocabulary: true,
  enforceClinicalClaim: false,
  enforceCommercialRestriction: true,
};

function avisar(texto: string) {
  return avisarLeadDaEscalacao(poolFalso(), ids, {
    motivo: "pediu_humano",
    channel: { send } as never,
    optedOutThisTurn: false,
    now: new Date("2026-12-09T12:00:00.000Z"),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    corpo: { texto, travas: TRAVAS_DO_TURNO },
  });
}

const PROMESSA = "Vou passar seu pedido para atendimento humano, que vai avaliar a sua situacao.";

beforeEach(() => send.mockClear());

describe("#5525 — a fala retida passa pelas travas de conteúdo do turno", () => {
  it("controle: a promessa limpa sai (a passagem é fato, e nenhuma trava de conteúdo tem o que barrar)", async () => {
    const desfecho = await avisar(PROMESSA);
    expect(desfecho.avisado).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("vocabulário interno do turno barra a fala retida — nada sai, o chamador decide o piso", async () => {
    const desfecho = await avisar(`${PROMESSA} Chamei crm_list_webhook_sources e não achei nada.`);
    expect(desfecho.avisado).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("a restrição comercial do turno vence o desarme que o aviso usa para o texto NOSSO", async () => {
    const desfecho = await avisar(`O plano custa R$ 499 por mês. ${PROMESSA}`);
    expect(desfecho.avisado).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("#5525 — as travas moram num ponto só do turno", () => {
  it("send_message e a fala retida pedem as travas à MESMA função", () => {
    const fonte = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");
    expect(fonte.match(/const travasDoCorpoDoModelo = /g) ?? []).toHaveLength(1);
    // Os dois consumidores: o `...(await travasDoCorpoDoModelo())` do send_message e o
    // `travas: await travasDoCorpoDoModelo()` da fala retida.
    expect(fonte.match(/await travasDoCorpoDoModelo\(\)/g) ?? []).toHaveLength(2);
    // #5530: as travas da fala retida somam o teto de respostas — ver
    // `5530-fala-retida-respeita-o-teto.test.ts`.
    // Frase configurada do tenant: texto do produto, leva só o teto
    // (`aviso-configurado-vence-fala-retida.test.ts`); a FALA DO MODELO segue com as travas.
    expect(fonte).toMatch(
      /texto: decisao\.corpoRetido,\s*travas: \{\s*(?:\/\/[^\n]*\n\s*)?\.\.\.\(decisao\.daFraseConfigurada === true \? \{\} : await travasDoCorpoDoModelo\(\)\)/,
    );
  });
});
