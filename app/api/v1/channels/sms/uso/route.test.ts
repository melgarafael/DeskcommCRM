import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O uso de SMS do mês, lido na conta da conexão (#4415). Só leitura: com o
 * módulo desligado responde 404 antes de ler o banco; sem conexão ativa, sem
 * chave ou com a conta fora do ar, devolve `data: null` e não lança.
 */
const ORG = "dddddddd-0000-4000-8000-000000000001";
const NUMERO_ID = "PN" + "c".repeat(32);
const h = vi.hoisted(() => ({
  ligado: true,
  lidas: 0,
  papeis: [] as string[],
  sessao: null as null | Record<string, unknown>,
  conexao: null as null | Record<string, unknown>,
  lido: null as unknown,
  perguntas: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/auth/require-role", () => ({
  // Registra o papel PEDIDO: um dublê que devolve `ok` sem olhar o argumento
  // deixa a rota trocar `admin` por `viewer` com todos os casos verdes.
  requireRole: async (papel: string) => {
    h.papeis.push(papel);
    return {
      ok: true,
      user: { id: "dddddddd-0000-4000-8000-0000000000ee", idioma: "pt-BR" },
      org: { orgId: "dddddddd-0000-4000-8000-000000000001", role: "admin" },
    };
  },
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => h.ligado }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/channels/sms", () => ({
  acharSessaoDeSms: async () => {
    h.lidas++;
    return h.sessao;
  },
  conexaoDeSms: async (_db: unknown, lookup: { organizationId: string; numeroId: string }) =>
    h.conexao ? { ...h.conexao, organizationId: lookup.organizationId, numeroPedido: lookup.numeroId } : null,
  usoDoMes: async (conexao: Record<string, unknown>) => {
    h.perguntas.push(conexao);
    return h.lido;
  },
}));

import { GET } from "./route";

const ler = async () => {
  const r = await GET(new NextRequest("http://localhost/api/v1/channels/sms/uso"));
  return { status: r.status, corpo: (await r.json()) as { data?: Record<string, unknown> | null } };
};

beforeEach(() => {
  h.ligado = true;
  h.lidas = 0;
  h.papeis = [];
  h.sessao = { id: "s1", numeroId: NUMERO_ID, archivedAt: null };
  h.conexao = { accountSid: "AC" + "0".repeat(32), authToken: "x".repeat(32) };
  h.lido = {
    ok: true,
    uso: {
      inicio: "2026-12-01",
      fim: "2026-12-16",
      atualizadoEm: "2026-12-16T12:00:00+00:00",
      moeda: "USD",
      sms: { mensagens: 120, preco: 1.02 },
      mms: { mensagens: 0, preco: 0 },
      taxasDasOperadoras: 0.36,
      registroA2p: 0,
      total: 1.38,
    },
  };
  h.perguntas = [];
});

describe("/api/v1/channels/sms/uso", () => {
  it("só admin: é esse o papel que a rota pede à porta da sessão", async () => {
    await ler();
    expect(h.papeis).toEqual(["admin"]);
  });

  it("com o módulo desligado responde 404 sem ler a sessão nem perguntar à conta", async () => {
    h.ligado = false;
    expect((await ler()).status).toBe(404);
    expect(h.lidas).toBe(0);
    expect(h.perguntas).toEqual([]);
  });

  it("lê na conta da conexão DESTA organização e devolve o uso no contrato da API", async () => {
    const r = await ler();
    expect(r.status).toBe(200);
    expect(r.corpo.data).toEqual({
      period_start: "2026-12-01",
      period_end: "2026-12-16",
      as_of: "2026-12-16T12:00:00+00:00",
      currency: "USD",
      sms: { messages: 120, price: 1.02 },
      mms: { messages: 0, price: 0 },
      carrier_fees: 0.36,
      registration_fees: 0,
      total: 1.38,
    });
    expect(h.perguntas).toHaveLength(1);
    expect(h.perguntas[0]).toMatchObject({ organizationId: ORG, numeroPedido: NUMERO_ID });
  });

  it("conta que não respondeu: null, depois de perguntar", async () => {
    h.lido = { ok: false, detalhe: "401" };
    expect((await ler()).corpo.data).toBeNull();
    expect(h.perguntas).toHaveLength(1);
  });

  it("chave que não decifra: null, sem perguntar à conta", async () => {
    h.conexao = null;
    expect((await ler()).corpo.data).toBeNull();
    expect(h.perguntas).toEqual([]);
  });

  it("conexão arquivada: null, sem perguntar à conta (mesmo com a chave legível)", async () => {
    h.sessao = { id: "s1", numeroId: NUMERO_ID, archivedAt: "2026-12-01T00:00:00Z" };
    expect((await ler()).corpo.data).toBeNull();
    expect(h.perguntas).toEqual([]);
  });

  it("sem conexão nenhuma: null, sem perguntar à conta", async () => {
    h.sessao = null;
    expect((await ler()).corpo.data).toBeNull();
    expect(h.perguntas).toEqual([]);
  });
});
