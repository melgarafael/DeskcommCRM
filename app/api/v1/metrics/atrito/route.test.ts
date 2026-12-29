import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

import { GET } from "./route";

const { readSettings, rpc, quem } = vi.hoisted(() => ({
  quem: { via: "session", papelDaSessao: "manager" } as { via: string; papelDaSessao?: string },
  readSettings: vi.fn(),
  rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
}));

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({ ok: true, organizationId: "org-a", supabase: { rpc }, ...quem }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: readSettings }) }) }),
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function request() {
  return GET(new NextRequest("http://localhost/api/v1/metrics/atrito"));
}

it("does not publish a default threshold when reading the settings fails", async () => {
  readSettings.mockResolvedValueOnce({ data: null, error: { message: "settings timeout" } });
  const response = await request();
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({ error: { code: "internal_error" } });
  expect(rpc).not.toHaveBeenCalled();
});

it.each([
  { settings: {}, hours: 72 },
  { settings: { atrito: { abandono_horas: 24 } }, hours: 24 },
])("uses $hours hours after a successful read", async ({ settings, hours }) => {
  readSettings.mockResolvedValueOnce({ data: { settings }, error: null });
  const response = await request();
  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledWith("fn_atrito_metrics", expect.objectContaining({ p_abandono_horas: hours }));
  expect((await response.json()).data.regua.abandono_horas).toBe(hours);
});

it("a data do aviso de passagens sai no fuso da organização", async () => {
  readSettings.mockResolvedValueOnce({ data: { settings: {}, timezone: "America/Sao_Paulo" }, error: null });
  // 1h UTC do dia 2 ainda é dia 1 em São Paulo.
  rpc.mockResolvedValueOnce({
    data: {
      escopo: { ate: "2026-09-01T03:00:00+00:00" },
      cliente: { pedidos_de_humano: 2, passagens_registro_desde: "2026-08-02T01:00:00+00:00" },
      empresa: {},
      eficiencia: {},
    },
    error: null,
  });
  const { data } = await (await request()).json();
  const medida = data.pares
    .flatMap((p: { danos: Array<{ chave: string; nota?: string }> }) => p.danos)
    .find((d: { chave: string }) => d.chave === "pedidos_de_humano");
  expect(medida.nota).toContain("Contado desde 01/08/2026.");
});

it.each([
  { via: "session", papelDaSessao: "agent", modo: undefined, restrita: true },
  { via: "session", papelDaSessao: "agent", modo: "own", restrita: true },
  { via: "session", papelDaSessao: "agent", modo: "all", restrita: false },
  { via: "session", papelDaSessao: "manager", modo: "own", restrita: false },
  { via: "token", papelDaSessao: undefined, modo: "own", restrita: false },
])("$via $papelDaSessao, visibilidade $modo: nota de número parcial = $restrita", async (caso) => {
  Object.assign(quem, { via: caso.via, papelDaSessao: caso.papelDaSessao });
  readSettings.mockResolvedValueOnce({ data: { settings: { visibility_mode: caso.modo } }, error: null });
  const { data } = await (await request()).json();
  const notas = JSON.stringify(data.pares);
  expect(notas).toContain("Confiança perdida na automação.");
  expect(notas.includes("O atendente vê só as passagens")).toBe(caso.restrita);
});
