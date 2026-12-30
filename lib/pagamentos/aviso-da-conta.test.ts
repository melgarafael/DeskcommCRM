import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { tabelasEmMemoria } from "@/tests/helpers/tabelas-em-memoria";

/** O aviso por conta: quem entra, o que é ignorado e quando a leitura vira sinal. */
const h = vi.hoisted(() => ({ ligado: true, permitido: true, baldes: [] as string[], vistos: new Set<string>(), leituras: [] as string[], resultado: { ok: true } as Record<string, unknown> }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => h.ligado }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: async (b: string) => (h.baldes.push(b), { allowed: h.permitido }) }));
vi.mock("@/lib/api/idempotency", () => ({
  comIdempotencia: async (e: { endpoint: string; chave: string; executar: () => Promise<object> }) => {
    const k = `${e.endpoint}|${e.chave}`;
    if (h.vistos.has(k)) return { tipo: "replay" };
    h.vistos.add(k);
    return { tipo: "executou", ...(await e.executar()) };
  },
}));
vi.mock("./conferir", () => ({ conferirCobranca: async (_: unknown, c: { id: string }) => (h.leituras.push(c.id), h.resultado) }));
vi.mock("./conta", () => ({
  contaPeloLocalizador: async (_: unknown, _p: string, l: string) => (l === "loc" ? { id: "conta-1", organization_id: "org-1" } : null),
  segredoDoAviso: () => "segredo",
  abrirConta: () => ({ ctx: {} }),
  carimbarAviso: async () => {},
}));

import { receberAvisoDaConta } from "./aviso-da-conta";

let banco: ReturnType<typeof tabelasEmMemoria>;
const avisar = async (over: { l?: string; token?: string; corpo?: unknown } = {}) => {
  const req = new NextRequest("https://crm.exemplo/api", {
    method: "POST",
    headers: { "asaas-access-token": over.token ?? "segredo" },
    body: JSON.stringify(over.corpo ?? { id: "evt_1&9", event: "PAYMENT_RECEIVED", payment: { id: "pay_1" } }),
  });
  const r = await receberAvisoDaConta(req, banco.cliente as unknown as SupabaseClient, { provedor: "asaas", localizador: over.l ?? "loc", requestId: "r" });
  return { status: r.status, data: ((await r.json()) as { data?: Record<string, unknown> }).data };
};

beforeEach(() => {
  Object.assign(h, { ligado: true, permitido: true, baldes: [], vistos: new Set(), leituras: [], resultado: { ok: true } });
  const base = { organization_id: "org-1", gateway_id: "conta-1" };
  banco = tabelasEmMemoria({
    pagamento_recebimentos: [
      { ...base, id: "c1", provedor_ref: "pay_1", referencia: "REF1", status: "pendente" },
      { ...base, id: "c2", provedor_ref: null, referencia: "REF2", status: "criando" },
      { ...base, id: "c3", gateway_id: "conta-2", provedor_ref: "pay_3", referencia: "REF3", status: "pendente" },
    ],
  });
});

describe("aviso por conta", () => {
  it("lê a cobrança na hora, e a repetição do mesmo evento não lê de novo", async () => {
    expect(await avisar()).toMatchObject({ status: 200, data: { recebido: true, lida: true } });
    expect(await avisar()).toMatchObject({ status: 200, data: { duplicado: true } });
    expect(h.leituras).toEqual(["c1"]);
    expect(banco.rpcs).toEqual([]);
  });

  it("segredo errado e localizador desconhecido: 401 igual, e só recusa entra no balde", async () => {
    expect((await avisar({ token: "outro" })).status).toBe(401);
    expect((await avisar({ l: "nada" })).status).toBe(401);
    h.permitido = false;
    expect((await avisar({ token: "outro" })).status).toBe(429);
    expect(h.leituras).toEqual([]);
  });

  it("módulo desligado para a empresa: 200 e nada", async () => {
    h.ligado = false;
    expect(await avisar()).toMatchObject({ status: 200, data: { ignorado: "modulo_desligado" } });
    expect(h.leituras).toEqual([]);
  });

  it("venda que o CRM não criou, ou de outra conta: 200 sem gastar leitura", async () => {
    for (const id of ["pay_x", "pay_3"]) {
      expect(await avisar({ corpo: { id: `e${id}`, event: "PAYMENT_RECEIVED", payment: { id } } })).toMatchObject({ status: 200, data: { ignorado: "cobranca_de_fora" } });
    }
    expect(h.leituras).toEqual([]);
  });

  it("chegou antes de a criação gravar: casa pela referência e deixa para o sinal", async () => {
    await avisar({ corpo: { id: "e2", event: "PAYMENT_CREATED", payment: { id: "pay_2", externalReference: "REF2" } } });
    expect(h.leituras).toEqual([]);
    expect(banco.rpcs[0]!.args).toMatchObject({ p_event_type: "pagamento.sinal", p_payload: { recebimento_id: "c2" } });
  });

  it("gateway lento vira sinal; acima do teto de leituras espera a conferência", async () => {
    h.resultado = { ok: false, transitorio: true };
    expect(await avisar()).toMatchObject({ status: 200, data: { lida: false } });
    expect(banco.rpcs).toHaveLength(1);
    h.permitido = false;
    expect((await avisar({ corpo: { id: "e9", event: "PAYMENT_RECEIVED", payment: { id: "pay_1" } } })).status).toBe(200);
    expect(banco.rpcs).toHaveLength(1);
  });

  it("autenticado com corpo estranho: 200, para a fila da conta não parar", async () => {
    expect((await avisar({ corpo: { qualquer: 1 } })).status).toBe(200);
  });
});
