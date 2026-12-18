import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O cartão "Receber as respostas" afirmava, depois de recarregar a página, que
 * o número já apontava para cá mesmo quando não apontava: o GET da conexão não
 * devolvia esse estado (revisão do #4574, 16/12). Esta rota pergunta à conta
 * de SMS e devolve `true`, `false` ou `null` (não deu para perguntar).
 */
const ORG = "dddddddd-0000-4000-8000-000000000001";
const NUMERO_ID = "PN" + "c".repeat(32);
const h = vi.hoisted(() => ({
  ligado: true,
  lidas: 0,
  papeis: [] as string[],
  sessao: null as null | Record<string, unknown>,
  conexao: null as null | Record<string, unknown>,
  leitura: "apontado" as "apontado" | "outro_endereco" | "sem_resposta",
  perguntas: [] as Array<{ numeroId: string; url: string; organizationId?: string }>,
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
vi.mock("@/lib/webhooks/url-publica", () => ({ basePublicaDaInstalacao: () => "https://crm.exemplo.com.br" }));
vi.mock("@/lib/channels/sms", () => ({
  acharSessaoDeSms: async () => {
    h.lidas++;
    return h.sessao;
  },
  conexaoDeSms: async (_db: unknown, lookup: { organizationId: string; numeroId: string }) =>
    h.conexao ? { ...h.conexao, organizationId: lookup.organizationId } : null,
  recebimentoDoNumero: async (conexao: { organizationId?: string }, numeroId: string, url: string) => {
    h.perguntas.push({ numeroId, url, organizationId: conexao.organizationId });
    return h.leitura;
  },
}));

import { GET } from "./route";

const url = "http://localhost/api/v1/channels/sms/recebimento";
const ler = async () => {
  const r = await GET(new NextRequest(url));
  return { status: r.status, corpo: (await r.json()) as { data?: { receiving_configured: boolean | null } } };
};

beforeEach(() => {
  h.ligado = true;
  h.lidas = 0;
  h.papeis = [];
  h.sessao = { id: "s1", numeroId: NUMERO_ID, webhookPathToken: "tok", archivedAt: null };
  h.conexao = { accountSid: "AC" + "0".repeat(32), authToken: "x".repeat(32), numeroId: NUMERO_ID };
  h.leitura = "apontado";
  h.perguntas = [];
});

describe("/api/v1/channels/sms/recebimento", () => {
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

  it("pergunta pela URL de recebimento DESTA conexão, na conta da organização da sessão", async () => {
    const r = await ler();
    expect(r.status).toBe(200);
    expect(r.corpo.data?.receiving_configured).toBe(true);
    expect(h.perguntas).toEqual([
      { numeroId: NUMERO_ID, url: "https://crm.exemplo.com.br/api/v1/webhooks/channel/tok", organizationId: ORG },
    ]);
  });

  it("número que entrega noutro lugar devolve false (o cartão mostra o aviso)", async () => {
    h.leitura = "outro_endereco";
    expect((await ler()).corpo.data?.receiving_configured).toBe(false);
  });

  it("devolve null, sem afirmar nada, quando não dá para perguntar", async () => {
    h.leitura = "sem_resposta";
    expect((await ler()).corpo.data?.receiving_configured).toBeNull();

    h.conexao = null; // a chave não decifra
    expect((await ler()).corpo.data?.receiving_configured).toBeNull();

    h.sessao = { id: "s1", numeroId: NUMERO_ID, webhookPathToken: "tok", archivedAt: "2026-12-01T00:00:00Z" };
    expect((await ler()).corpo.data?.receiving_configured).toBeNull();

    h.sessao = null;
    expect((await ler()).corpo.data?.receiving_configured).toBeNull();
    // Nenhum desses casos chegou à conta de SMS, além do primeiro.
    expect(h.perguntas).toHaveLength(1);
  });
});
