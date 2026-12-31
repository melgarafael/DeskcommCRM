/**
 * O PATCH PARCIAL da regra de "data da estadia" (Hotelaria) passa pela mesma
 * régua da criação.
 *
 * Nasceu da observação 1 do Verificador na T5 (DES-2527): o refine
 * `exigirConfigDaEstadia` só olha quando o `trigger_event` vem no corpo, então
 * um PATCH só com `trigger_config` numa regra que JÁ é da estadia gravava
 * `{ ancora: "meio" }` e o cron a pulava calado. A rota confere o par mesclado
 * com a regra gravada.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  gravada: { id: "", trigger_event: "", trigger_config: {} as unknown, actions: [] as unknown[], conditions: [] as unknown[] },
  atualizou: false,
}));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "11111111-1111-4111-8111-111111111111", idioma: "pt-BR" },
    org: { orgId: ORG, role: "manager" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const cadeia = {
        select: () => cadeia,
        eq: () => cadeia,
        in: () => cadeia,
        update: () => {
          deps.atualizou = true;
          return cadeia;
        },
        maybeSingle: async () => ({ data: deps.gravada, error: null }),
        single: async () => ({ data: deps.gravada, error: null }),
      };
      return cadeia;
    },
  }),
}));

import { PATCH } from "@/app/api/v1/automation-rules/[id]/route";
import { MENSAGEM_DA_CONFIG_DA_ESTADIA } from "@/lib/hotelaria/gatilhos";

const ORG = "22222222-2222-4222-8222-222222222222";
const REGRA = "33333333-3333-4333-8333-333333333333";

function patch(corpo: unknown) {
  return PATCH(
    new NextRequest(`https://crm.exemplo/api/v1/automation-rules/${REGRA}`, {
      method: "PATCH",
      body: JSON.stringify(corpo),
    }),
    { params: Promise.resolve({ id: REGRA }) },
  );
}

const AVISO = { type: "send_whatsapp_message", config: { text: "oi" } };

describe("rota PATCH: a configuração da estadia é conferida contra a regra gravada", () => {
  beforeEach(() => {
    deps.atualizou = false;
    deps.gravada = {
      id: REGRA,
      trigger_event: "hotelaria.data_da_estadia",
      trigger_config: { ancora: "chegada", dias: -1 },
      actions: [AVISO],
      conditions: [],
    };
  });

  it("só trigger_config com âncora desconhecida é 422 e não grava", async () => {
    const res = await patch({ trigger_config: { ancora: "meio", dias: 1 } });
    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { message: string } };
    expect(corpo.error.message).toBe(MENSAGEM_DA_CONFIG_DA_ESTADIA);
    expect(deps.atualizou).toBe(false);
  });

  it("só trigger_config com dias fora da faixa é 422", async () => {
    const res = await patch({ trigger_config: { ancora: "saida", dias: 31 } });
    expect(res.status).toBe(422);
    expect(deps.atualizou).toBe(false);
  });

  it("religar uma regra gravada torta é 422", async () => {
    deps.gravada.trigger_config = { ancora: "meio" };
    const res = await patch({ is_active: true });
    expect(res.status).toBe(422);
    expect(deps.atualizou).toBe(false);
  });

  it("controle: trigger_config válido passa", async () => {
    const res = await patch({ trigger_config: { ancora: "saida", dias: 2 } });
    expect(res.status).toBe(200);
    expect(deps.atualizou).toBe(true);
  });

  it("controle: desligar a regra torta passa (ninguém fica preso)", async () => {
    deps.gravada.trigger_config = { ancora: "meio" };
    const res = await patch({ is_active: false });
    expect(res.status).toBe(200);
  });

  it("controle: trigger_config numa regra de outro gatilho não passa por esta régua", async () => {
    deps.gravada.trigger_event = "contact.created";
    const res = await patch({ trigger_config: { uma_vez_por_contato: true } });
    expect(res.status).toBe(200);
  });
});
