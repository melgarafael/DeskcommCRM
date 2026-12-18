import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A RECUSA DO ATENDIMENTO AUTOMATIZADO PERMANECE QUANDO O CONSENTIMENTO DO
 * CONTATO É REGRAVADO PELA EDIÇÃO DO CONTATO.
 *
 * A regra: regravar outros campos de consentimento não remove a recusa que o
 * titular registrou (`consent.automated_service`). O PATCH de contato funde o
 * consentimento por finalidade; a finalidade `automated_service`, uma vez
 * recusada, sai do PATCH como entrou.
 *
 * Duas regras somadas a ela, no mesmo ponto do PATCH:
 *
 * - o pedido que marca concessão nessa finalidade para quem a recusou é
 *   respondido com o motivo (409 `state_conflict`), e nada do pedido é gravado;
 * - a recusa marcada pela edição do contato tem o efeito da recusa pelo
 *   formulário: liga a trava de atendimento humano e retira a autorização de IA.
 *
 * Os controles são a instalação comum: contato sem a recusa segue gravando o
 * que o PATCH mandou, inclusive nessa finalidade, e a trava não é tocada.
 *
 * ─── SABOTAGEM ─────────────────────────────────────────────────────────────
 * Em `patchContactHandler` (`app/api/v1/contacts/_handler.ts`):
 * - tirar `preservarRecusaDoAtendimentoAutomatizado`: os casos "reenviar a
 *   recusa em outro formato" ficam vermelhos;
 * - tirar o `throw` do 409: os casos "responde o motivo" ficam vermelhos;
 * - tirar `efeitoDaRecusaDoAtendimentoAutomatizado`: os casos "liga a trava"
 *   ficam vermelhos.
 */
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => false,
  hashEmail: (e: string) => e,
}));

import { ApiError } from "@/lib/api/types";
import { recusouAtendimentoAutomatizado } from "@/lib/lgpd/recusa-registrada";

const ORG = "c05e7a00-0000-4000-8000-000000000011";
const CONTATO = "c05e7a00-0000-4000-8000-0000000000d1";
const USUARIO = "c05e7a00-0000-4000-8000-0000000000b1";

/** O formato que `fn_authorize_ai_form_capture` grava (`supabase/baseline.sql`). */
const RECUSA = { declined_at: "2026-12-17T12:00:00.000Z", source: "formulario:fonte-1" };

let estadoAtual: Record<string, unknown>;
let gravado: Record<string, unknown> | null;

function clienteFalso(): unknown {
  return {
    from: () => ({
      select: () => {
        const chain = { eq: () => chain, maybeSingle: async () => ({ data: estadoAtual, error: null }) };
        return chain;
      },
      update: (patch: Record<string, unknown>) => {
        gravado = patch;
        const chain = {
          eq: () => chain,
          select: () => chain,
          maybeSingle: async () => ({ data: { ...estadoAtual, ...patch }, error: null }),
        };
        return chain;
      },
    }),
    rpc: () => ({ then: (r: (v: unknown) => unknown) => r({ error: null }) }),
  };
}

async function patch(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { patchContactHandler } = await import("@/app/api/v1/contacts/_handler");
  await patchContactHandler(
    clienteFalso() as never,
    { organization_id: ORG, actor: { type: "user", id: USUARIO }, requestId: "req-1" },
    CONTATO,
    input as never,
  );
  return (gravado?.consent ?? {}) as Record<string, unknown>;
}

/** O PATCH recusado: devolve o erro, ou `null` quando o handler aceitou. */
async function recusaDoPatch(input: Record<string, unknown>): Promise<ApiError | null> {
  try {
    await patch(input);
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
}

const EFEITO_DA_RECUSA = { force_human: true, ai_authorized_at: null, ai_authorized_reason: null };

beforeEach(() => {
  gravado = null;
  estadoAtual = {
    id: CONTATO,
    organization_id: ORG,
    is_anonymized: false,
    tags: [],
    email: null,
    phone_number: "+5585999999999",
    name: "Maria Exemplo",
    display_name: "Maria Exemplo",
    consent: { marketing: { granted_at: null, source: null, version: null }, automated_service: RECUSA },
  };
});

describe("PATCH de contato e a recusa do atendimento automatizado", () => {
  it.each([
    ["concessão", { granted: true, granted_at: "2026-12-18T00:00:00.000Z" }],
    ["nulo", null],
  ])("marcar %s para quem recusou: responde o motivo e não grava nada", async (_nome, valor) => {
    const erro = await recusaDoPatch({ name: "Outro Nome", consent: { automated_service: valor } });

    expect(erro, "o PATCH foi aceito").not.toBeNull();
    expect(erro?.status).toBe(409);
    expect(erro?.code).toBe("state_conflict");
    expect(erro?.details).toEqual({ campo: "consent.automated_service" });
    expect(erro?.message).toBe(
      "Este contato recusou o atendimento por IA. A edição do contato não altera essa recusa.",
    );
    // O padrão do handler (a recusa "sem interesse"): o pedido recusado não grava campo nenhum.
    expect(gravado).toBeNull();
  });

  // A régua é a da devolução ao agente (`recusouAtendimentoAutomatizado`): com a
  // finalidade presente, só a concessão explícita não é recusa. O que lá conta
  // como recusa é o que aqui não se troca por concessão.
  it.each([
    ["booleano solto", false],
    ["objeto vazio", {}],
    ["granted em texto", { granted: "false" }],
    ["granted: false da ficha", { granted: false }],
  ])("formato %s no registro anterior: marcar concessão responde o motivo", async (_nome, anterior) => {
    estadoAtual.consent = { automated_service: anterior };

    const erro = await recusaDoPatch({ consent: { automated_service: { granted: true } } });

    expect(erro?.status).toBe(409);
    expect(erro?.details).toEqual({ campo: "consent.automated_service" });
    expect(gravado).toBeNull();
  });

  it("reenviar a MESMA recusa passa, e o registro fica como estava", async () => {
    const consent = await patch({ consent: { automated_service: RECUSA } });

    expect(consent.automated_service).toEqual(RECUSA);
  });

  // Doc 539: o reaceite do titular pelo formulário é comparado com `declined_at`. A recusa NOVA que devolvesse o
  // registro anterior ficaria com a data velha, e um aceite assinado antes dela venceria.
  it.each([
    ["objeto vazio", {}],
    ["granted: false", { granted: false }],
    ["com data mandada pelo cliente", { granted: false, declined_at: "2020-01-01T00:00:00.000Z" }],
  ])("recusa NOVA (%s) em quem já recusou: grava a hora do servidor, a mais nova", async (_nome, valor) => {
    const antes = Date.now();
    const consent = await patch({ consent: { automated_service: valor } });

    const gravada = consent.automated_service as Record<string, unknown>;
    expect(recusouAtendimentoAutomatizado(consent)).toBe(true);
    expect(Date.parse(String(gravada.declined_at))).toBeGreaterThanOrEqual(antes);
    // O telefone é o da PRIMEIRA recusa: a anterior não tinha, e a repetida não o acrescenta.
    expect(gravada).not.toHaveProperty("declined_phone");
  });

  it.each([
    ["um telefone", "+5585999999999"],
    ["telefone nulo", null],
  ])("recusa repetida num PATCH que troca o telefone: o declined_phone da primeira recusa (%s) não muda", async (_nome, primeiro) => {
    estadoAtual.consent = { automated_service: { ...RECUSA, declined_phone: primeiro } };

    const consent = await patch({ phone_number: "+5511977776666", consent: { automated_service: { granted: false, declined_phone: "+5511977776666" } } });

    expect((consent.automated_service as Record<string, unknown>).declined_phone).toBe(primeiro);
  });

  it("recusa nova em contato SEM telefone: guarda o telefone nulo (o formulário não a desfaz)", async () => {
    estadoAtual.consent = {};
    estadoAtual.phone_number = null;

    const consent = await patch({ consent: { automated_service: { granted: false } } });

    expect(consent.automated_service).toMatchObject({ granted: false, declined_phone: null });
  });

  it("recusa anterior SEM hora utilizável vence a recusa nova (falha fechada)", async () => {
    estadoAtual.consent = { automated_service: { granted: false } };

    const consent = await patch({ consent: { automated_service: { declined_at: "agora", source: "ficha" } } });

    expect(consent.automated_service).toEqual({ granted: false });
  });

  it("CONTROLE — quem concedeu pode registrar a recusa pela ficha", async () => {
    estadoAtual.consent = { automated_service: { granted: true } };

    const antes = Date.now();
    const consent = await patch({ consent: { automated_service: { granted: false } } });

    expect(consent.automated_service).toMatchObject({ granted: false, declined_phone: "+5585999999999" });
    expect(Date.parse(String((consent.automated_service as Record<string, unknown>).declined_at))).toBeGreaterThanOrEqual(antes);
  });

  it("gravar outra finalidade passa e mantém a recusa", async () => {
    const consent = await patch({ consent: { marketing: { granted: true } } });

    expect(consent.marketing).toEqual({ granted: true });
    expect(consent.automated_service).toEqual(RECUSA);
  });

  it("CONTROLE — sem recusa registrada, a finalidade é gravada como o PATCH mandou", async () => {
    estadoAtual.consent = { marketing: { granted_at: null, source: null, version: null } };

    const consent = await patch({ consent: { automated_service: { granted: true } } });

    expect(consent).toEqual({
      marketing: { granted_at: null, source: null, version: null },
      automated_service: { granted: true },
    });
  });

  it("CONTROLE — contato sem o campo de consentimento: o PATCH grava só o que mandou", async () => {
    estadoAtual.consent = null;

    const consent = await patch({ consent: { transactional: { granted: true } } });

    expect(consent).toEqual({ transactional: { granted: true } });
  });

  it("CONTROLE — registrar a recusa pela ficha continua possível", async () => {
    estadoAtual.consent = {};

    const consent = await patch({ consent: { automated_service: { granted: false } } });

    expect(recusouAtendimentoAutomatizado(consent)).toBe(true);
  });
});

describe("a recusa marcada pela edição do contato liga a trava de atendimento humano", () => {
  it.each([
    ["granted: false", { granted: false }],
    ["declined_at", { declined_at: "2026-12-17T12:00:00.000Z" }],
  ])("registrar a recusa (%s): o PATCH grava a trava e retira a autorização de IA", async (_nome, valor) => {
    estadoAtual.consent = {};

    await patch({ consent: { automated_service: valor } });

    expect(recusouAtendimentoAutomatizado(gravado?.consent)).toBe(true);
    expect(gravado).toMatchObject(EFEITO_DA_RECUSA);
  });

  it("quem concedeu e passa a recusar pela ficha: a trava é ligada", async () => {
    estadoAtual.consent = { automated_service: { granted: true } };

    await patch({ consent: { automated_service: { granted: false } } });

    expect(gravado).toMatchObject(EFEITO_DA_RECUSA);
  });

  it("gravar outra finalidade de quem já recusou mantém a trava ligada", async () => {
    await patch({ consent: { marketing: { granted: true } } });

    expect(gravado).toMatchObject(EFEITO_DA_RECUSA);
  });

  it.each([
    ["sem a finalidade", {}, { marketing: { granted: true } }],
    ["concessão registrada", { automated_service: { granted: true } }, { marketing: { granted: true } }],
    ["concessão marcada agora", {}, { automated_service: { granted: true } }],
  ])("CONTROLE — %s: o PATCH não toca a trava nem a autorização de IA", async (_nome, anterior, consent) => {
    estadoAtual.consent = anterior;

    await patch({ consent });

    expect(gravado).not.toBeNull();
    expect(gravado).not.toHaveProperty("force_human");
    expect(gravado).not.toHaveProperty("ai_authorized_at");
    expect(gravado).not.toHaveProperty("ai_authorized_reason");
  });

  it("CONTROLE — PATCH sem consentimento, em quem recusou: só o campo pedido é gravado", async () => {
    await patch({ name: "Maria Outro Nome" });

    expect(gravado).not.toBeNull();
    expect(gravado).not.toHaveProperty("force_human");
    expect(gravado).not.toHaveProperty("consent");
  });
});
