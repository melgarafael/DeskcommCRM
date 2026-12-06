import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Captação por webhook: o telefone SEM DDI é lido no país da FONTE, e na falta
 * dele, no da organização — e só no Brasil quando nenhum dos dois decidiu.
 *
 * Antes, `0981123456` (Paraguai) virava `+55 0981123456` e `595981123456` sem `+`
 * virava `null`. O que este arquivo prende, pela rota de verdade:
 *
 *  1. fonte com `default_country = PY`: `0981123456` → `+595981123456`;
 *  2. fonte SEM país, organização em `PY`: o mesmo número, a mesma leitura;
 *  3. nenhum dos dois: o comportamento de antes — Brasil (regressão zero);
 *  4. `+`/`00` na frente trazem o próprio país, seja qual for o padrão;
 *  5. o formulário HTML (`x-www-form-urlencoded`) segue o mesmo caminho.
 */

const h = vi.hoisted(() => ({
  fonte: {} as Record<string, unknown>,
  paisDaOrganizacao: null as string | null,
  registrar: vi.fn(async () => undefined),
  criarLead: vi.fn(async (..._args: unknown[]) => ({ id: "lead-novo" })),
}));

function cadeia(tabela: string): unknown {
  const resultado = {
    data:
      tabela === "webhook_sources"
        ? h.fonte
        : tabela === "organizations"
          ? { default_phone_country: h.paisDaOrganizacao }
          : null,
    error: null,
  };
  const proxy: unknown = new Proxy(() => undefined, {
    get(_alvo, prop) {
      if (prop === "then") return (ok: (v: unknown) => unknown) => ok(resultado);
      return () => proxy;
    },
  });
  return proxy;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: (t: string) => cadeia(t), rpc: async () => ({ data: null, error: null }) }),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/webhooks/captacao", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  registrarCaptacao: h.registrar,
}));
vi.mock("@/app/api/v1/leads/_handler", () => ({ createLeadHandler: h.criarLead }));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({ kickLocalPipeline: async () => undefined }));

import { POST } from "@/app/api/v1/webhooks/in/[token]/route";

const TOKEN = "token-da-fonte-0001";

const FONTE_BASE = {
  id: "fonte-1",
  name: "Formulário do site",
  organization_id: "org-1",
  secret_encrypted: null,
  default_pipeline_id: "pipe-1",
  default_stage_id: "stage-1",
  field_map: {},
  form_fields: [],
  redirect_to: null,
  is_active: true,
  authorize_ai_on_capture: false,
  default_country: null,
};

async function enviar(corpo: Record<string, string>, comoFormulario = false): Promise<Response> {
  const req = new NextRequest(`http://localhost/api/v1/webhooks/in/${TOKEN}`, {
    method: "POST",
    body: comoFormulario ? new URLSearchParams(corpo).toString() : JSON.stringify(corpo),
    headers: {
      "content-type": comoFormulario ? "application/x-www-form-urlencoded" : "application/json",
    },
  });
  return POST(req, { params: Promise.resolve({ token: TOKEN }) });
}

/** O telefone que a captação gravou no histórico "Leads recebidos" — o que ela leu do envio. */
function telefoneEntregue(): string | null {
  const chamada = h.registrar.mock.calls.at(-1) as unknown as [unknown, { capturedPhone?: string | null }] | undefined;
  return chamada?.[1]?.capturedPhone ?? null;
}

beforeEach(() => {
  h.fonte = { ...FONTE_BASE };
  h.paisDaOrganizacao = null;
  h.registrar.mockClear();
  h.criarLead.mockClear();
});

describe("telefone sem DDI na captação por webhook", () => {
  it("fonte com país padrão PY: 0981123456 vira +595981123456", async () => {
    h.fonte = { ...FONTE_BASE, default_country: "PY" };
    await enviar({ nome: "Ña Ana", telefone: "0981123456" });
    expect(telefoneEntregue()).toBe("+595981123456");
  });

  it("fonte sem país, organização em PY: a mesma leitura", async () => {
    h.paisDaOrganizacao = "PY";
    await enviar({ nome: "Ña Ana", telefone: "0981123456" });
    expect(telefoneEntregue()).toBe("+595981123456");
  });

  it("o país da fonte vence o da organização", async () => {
    h.fonte = { ...FONTE_BASE, default_country: "PT" };
    h.paisDaOrganizacao = "PY";
    await enviar({ nome: "Rui", telefone: "912 345 678" });
    expect(telefoneEntregue()).toBe("+351912345678");
  });

  it("controle — sem país em lugar nenhum, o Brasil de sempre", async () => {
    await enviar({ nome: "Dora", telefone: "(19) 99876-5432" });
    expect(telefoneEntregue()).toBe("+5519998765432");
  });

  it("controle — o país padrão não muda o número que já traz o DDI", async () => {
    h.fonte = { ...FONTE_BASE, default_country: "PY" };
    await enviar({ nome: "Dora", telefone: "+55 19 99876-5432" });
    expect(telefoneEntregue()).toBe("+5519998765432");
    await enviar({ nome: "Dora", telefone: "005519998765432" });
    expect(telefoneEntregue()).toBe("+5519998765432");
  });

  it("o formulário HTML (urlencoded) segue o mesmo caminho", async () => {
    h.fonte = { ...FONTE_BASE, default_country: "PY" };
    await enviar({ nome: "Ña Ana", telefone: "0981 123 456" }, true);
    expect(telefoneEntregue()).toBe("+595981123456");
  });

  it("país da fonte que não é país conhecido cai no da organização, sem quebrar a captação", async () => {
    h.fonte = { ...FONTE_BASE, default_country: "ZZ" };
    h.paisDaOrganizacao = null;
    await enviar({ nome: "Dora", telefone: "(19) 99876-5432" });
    expect(telefoneEntregue()).toBe("+5519998765432");
  });
});
