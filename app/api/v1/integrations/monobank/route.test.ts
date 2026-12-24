import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Monobank from "@/lib/pagamentos/monobank";

import { argumentos, bancoFalso, operacao, type BancoFalso, type Cadeia } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  pais: "UA" as string | null,
  papel: "" as string,
  chave: vi.fn(),
  auditorias: [] as Array<Record<string, unknown>>,
  banco: undefined as unknown as BancoFalso,
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async (papel: string) => {
    h.papel = papel;
    return { ok: true, user: { id: "u-1", idioma: "pt-BR" }, org: { orgId: "org-1" } };
  },
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco.cliente }));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: async () => "\\xcifrado",
  decryptWebhookSecret: async () => "token-antigo",
}));
vi.mock("@/lib/pagamentos/monobank", async (original) => ({
  ...(await original<typeof Monobank>()),
  chavePublica: h.chave,
}));
vi.mock("@/lib/audit", () => ({
  audit: async (e: Record<string, unknown>) => {
    h.auditorias.push(e);
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { ErroDaMono } from "@/lib/pagamentos/monobank";

import { GET, PUT } from "./route";

const fiscal = { ativa: true, item_nome: "Послуга", item_codigo: "1", taxas: [] };
const gravada = { status: "healthy", store_metadata: { chave_publica: "k", fiscal }, oauth_access_token_encrypted: "\\x1" };
let linha: unknown;
const responder = (c: Cadeia) => {
  if (c.tabela === "organizations") return { data: { country: h.pais } };
  return operacao(c) === "select" ? { data: linha } : { data: null };
};
const salvar = (corpo: unknown) =>
  PUT(new Request("http://localhost/api/v1/integrations/monobank", { method: "PUT", body: JSON.stringify(corpo) }));
const escritas = () => h.banco.cadeias.filter((c) => operacao(c) !== "select");

beforeEach(() => {
  h.pais = "UA";
  h.auditorias = [];
  h.banco = bancoFalso(responder);
  h.chave.mockReset().mockResolvedValue("chave-do-banco");
  linha = null;
});

describe("configuração do monobank", () => {
  it("guarda o token cifrado, a chave pública e a fiscalização, só para admin", async () => {
    const r = await salvar({ token: "token-novo-123", fiscal });

    expect(r.status).toBe(200);
    expect(h.papel).toBe("admin");
    expect(argumentos(escritas()[0]!, "upsert")![0]).toMatchObject({
      organization_id: "org-1",
      provider: "monobank",
      oauth_access_token_encrypted: "\\xcifrado",
      store_metadata: { chave_publica: "chave-do-banco", fiscal },
    });
    expect(JSON.stringify(h.auditorias)).not.toContain("token-novo-123");
  });

  it("token recusado pelo banco não é gravado", async () => {
    h.chave.mockRejectedValue(new ErroDaMono("token_recusado", 403));

    expect((await salvar({ token: "errado", fiscal })).status).toBe(422);
    expect(escritas()).toEqual([]);
  });

  it("primeira conexão sem token é recusada", async () => {
    expect((await salvar({ fiscal })).status).toBe(422);
    expect(escritas()).toEqual([]);
  });

  it("empresa fora da Ucrânia não conecta", async () => {
    h.pais = "BR";

    expect((await salvar({ token: "t", fiscal })).status).toBe(422);
    expect(escritas()).toEqual([]);
  });

  it("a leitura nunca devolve o token", async () => {
    linha = gravada;

    const texto = await (await GET()).text();

    expect(JSON.parse(texto).data).toEqual({ disponivel: true, conectada: true, fiscal });
    expect(texto).not.toContain("token-antigo");
  });
});
