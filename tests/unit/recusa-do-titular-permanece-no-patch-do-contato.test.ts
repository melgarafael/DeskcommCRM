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
 * Os controles são a instalação comum: contato sem a recusa segue gravando o
 * que o PATCH mandou, inclusive nessa finalidade.
 *
 * ─── SABOTAGEM ─────────────────────────────────────────────────────────────
 * Tirar `preservarRecusaDoAtendimentoAutomatizado` de `patchContactHandler`
 * (`app/api/v1/contacts/_handler.ts`): os dois primeiros casos ficam vermelhos,
 * e só eles.
 */
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => false,
  hashEmail: (e: string) => e,
}));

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
    ["objeto vazio", {}],
    ["concessão", { granted: true, granted_at: "2026-12-18T00:00:00.000Z" }],
    ["nulo", null],
  ])("regravar a finalidade com %s não remove a recusa", async (_nome, valor) => {
    const consent = await patch({ consent: { automated_service: valor } });

    expect(consent.automated_service).toEqual(RECUSA);
    expect(recusouAtendimentoAutomatizado(consent)).toBe(true);
  });

  // A régua é a da devolução ao agente (`recusouAtendimentoAutomatizado`): com a
  // finalidade presente, só a concessão explícita não é recusa. O que lá conta
  // como recusa é o que aqui permanece, na forma em que estava.
  it.each([
    ["booleano solto", false],
    ["objeto vazio", {}],
    ["granted em texto", { granted: "false" }],
    ["granted: false da ficha", { granted: false }],
  ])("formato %s no registro anterior: a edição não o troca por concessão", async (_nome, anterior) => {
    estadoAtual.consent = { automated_service: anterior };

    const consent = await patch({ consent: { automated_service: { granted: true } } });

    expect(consent.automated_service).toEqual(anterior);
    expect(recusouAtendimentoAutomatizado(consent)).toBe(true);
  });

  it("CONTROLE — quem concedeu pode registrar a recusa pela ficha", async () => {
    estadoAtual.consent = { automated_service: { granted: true } };

    const consent = await patch({ consent: { automated_service: { granted: false } } });

    expect(consent.automated_service).toEqual({ granted: false });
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
