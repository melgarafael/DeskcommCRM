import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A AUTORIZAÇÃO DO CONTATO PARA IA NÃO É GRAVADA PARA QUEM RECUSOU O
 * ATENDIMENTO AUTOMATIZADO.
 *
 * `autorizarContatoParaIA` é o ponto único que carimba `ai_authorized_at` para
 * campanha, prospecção, automação e retomada. A regra: o contato cujo
 * consentimento tem a recusa (`recusouAtendimentoAutomatizado`, a régua da
 * devolução ao agente) não é autorizado, e a função responde `autorizou: false`.
 *
 * Os controles são a instalação comum: sem a pergunta, ou com a concessão, a
 * autorização é gravada como sempre.
 *
 * ─── SABOTAGEM ─────────────────────────────────────────────────────────────
 * Tirar a consulta à régua de `autorizarContatoParaIA`: os casos "quem recusou"
 * e "leitura que falha" ficam vermelhos, e só eles.
 */
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { autorizarContatoParaIA } from "./autorizacao";

const ORG = "a0700000-0000-4000-8000-000000000001";
const CONTATO = "a0700000-0000-4000-8000-0000000000c1";

let consent: unknown;
let erroDeLeitura: { message: string } | null;
let gravacoes: Record<string, unknown>[];

function clienteFalso(): never {
  return {
    from: (tabela: string) => {
      expect(tabela).toBe("contacts");
      return {
        select: () => {
          const chain = {
            eq: () => chain,
            maybeSingle: async () =>
              erroDeLeitura ? { data: null, error: erroDeLeitura } : { data: { consent }, error: null },
          };
          return chain;
        },
        update: (patch: Record<string, unknown>) => {
          gravacoes.push(patch);
          const chain = {
            eq: () => chain,
            is: () => chain,
            select: () => chain,
            maybeSingle: async () => ({ data: { id: CONTATO }, error: null }),
          };
          return chain;
        },
      };
    },
  } as never;
}

const pedido = { organizationId: ORG, contactId: CONTATO, reason: "campanha:c-1" as const };

beforeEach(() => {
  consent = {};
  erroDeLeitura = null;
  gravacoes = [];
});

describe("autorizarContatoParaIA e a recusa do atendimento automatizado", () => {
  it.each([
    ["recusa do formulário", { automated_service: { declined_at: "2026-12-17T12:00:00.000Z" } }],
    ["recusa da ficha", { automated_service: { granted: false } }],
    ["formato inesperado", { automated_service: false }],
  ])("quem recusou (%s) não é autorizado, e nada é gravado", async (_nome, valor) => {
    consent = valor;

    const r = await autorizarContatoParaIA(clienteFalso(), pedido);

    expect(r).toEqual({ ok: true, autorizou: false });
    expect(gravacoes).toEqual([]);
  });

  it("leitura do consentimento que falha: não autoriza", async () => {
    erroDeLeitura = { message: "falhou" };

    const r = await autorizarContatoParaIA(clienteFalso(), pedido);

    expect(r).toEqual({ ok: false, autorizou: false });
    expect(gravacoes).toEqual([]);
  });

  it.each([
    ["sem a pergunta (o padrão da coluna)", {}],
    ["consentimento nulo", null],
    ["concessão", { automated_service: { granted: true } }],
    ["recusa de outra finalidade", { marketing: { granted: false } }],
  ])("CONTROLE — %s: a autorização é gravada", async (_nome, valor) => {
    consent = valor;

    const r = await autorizarContatoParaIA(clienteFalso(), pedido);

    expect(r).toEqual({ ok: true, autorizou: true });
    expect(gravacoes).toHaveLength(1);
    expect(gravacoes[0]).toMatchObject({ ai_authorized_reason: "campanha:c-1" });
  });
});
