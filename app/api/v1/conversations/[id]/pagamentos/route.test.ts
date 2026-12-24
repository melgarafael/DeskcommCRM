import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoFalso, type BancoFalso, type Resposta } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  autorizado: true,
  idioma: "pt-BR" as string,
  ligado: true,
  base: "https://crm.exemplo.com.br",
  chamadas: [] as unknown[],
  resultado: {} as unknown,
  auditorias: [] as Array<Record<string, unknown>>,
  /** O que a SESSÃO de quem pede lê em `conversations` (a policy já aplicada). */
  leituraDaSessao: {} as Resposta,
  sessao: undefined as unknown as BancoFalso,
  pais: null as string | null,
  credencial: null as unknown,
  link: { ok: true, link: "https://pay.mbnk.biz/abc" } as unknown,
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () =>
    h.autorizado
      ? {
          ok: true,
          user: { id: "cccccccc-0000-4000-8000-0000000000ee", idioma: h.idioma },
          org: { orgId: "cccccccc-0000-4000-8000-000000000001", role: "agent" },
        }
      : { ok: false, response: new Response("{}", { status: 403 }) },
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => h.ligado }));
vi.mock("@/lib/env", () => ({
  env: {
    get NEXT_PUBLIC_APP_URL() {
      return h.base;
    },
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => bancoFalso(() => ({ data: { country: h.pais } })).cliente,
}));
vi.mock("@/lib/pagamentos/monobank-cobranca", () => ({
  lerCredencialDaMono: async () => h.credencial,
  criarLinkDaMono: async () => h.link,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.sessao.cliente }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/audit", () => ({
  audit: async (entrada: Record<string, unknown>) => {
    h.auditorias.push(entrada);
  },
}));
vi.mock("@/lib/pagamentos/registrar", () => ({
  registrarRecebimento: async (_admin: unknown, entrada: unknown) => {
    h.chamadas.push(entrada);
    return h.resultado;
  },
}));

import { GET, POST } from "./route";

const ORG = "cccccccc-0000-4000-8000-000000000001";
const CONV = "cccccccc-0000-4000-8000-000000000002";
const REC = "cccccccc-0000-4000-8000-000000000005";
const TOKEN = "segredo-deste-recebimento-com-43-caracteres-x";

const pedir = (corpo: Record<string, unknown> = { provedor: "infinitepay", valor_cents: 15000 }, conversa = CONV) =>
  POST(
    new NextRequest(`http://localhost/api/v1/conversations/${conversa}/pagamentos`, {
      method: "POST",
      body: JSON.stringify(corpo),
    }),
    { params: Promise.resolve({ id: conversa }) },
  );

const sucesso = {
  ok: true,
  token: TOKEN,
  recebimento: {
    id: REC,
    organization_id: ORG,
    conversation_id: CONV,
    lead_id: null,
    provedor: "infinitepay",
    external_id: null,
    valor_cents: 15000,
    moeda: "BRL",
    status: "pendente",
    pago_em: null,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  h.autorizado = true;
  h.idioma = "pt-BR";
  h.ligado = true;
  h.base = "https://crm.exemplo.com.br";
  h.chamadas = [];
  h.auditorias = [];
  h.pais = null;
  h.credencial = { token: "t" };
  h.link = { ok: true, link: "https://pay.mbnk.biz/abc" };
  h.resultado = sucesso;
  h.leituraDaSessao = { data: { id: CONV } };
  h.sessao = bancoFalso(() => h.leituraDaSessao);
});

describe("POST /api/v1/conversations/[id]/pagamentos", () => {
  it("⭐ registra e entrega a URL do aviso: id do recebimento e segredo, uma vez, sem cache", async () => {
    const r = await pedir();
    expect(r.status).toBe(201);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    const { data } = (await r.json()) as { data: { url_do_aviso: string; recebimento_id: string } };
    const url = new URL(data.url_do_aviso);
    expect(url.origin + url.pathname).toBe("https://crm.exemplo.com.br/api/v1/webhooks/pagamento/infinitepay");
    expect(url.searchParams.get("r")).toBe(REC);
    expect(url.searchParams.get("t")).toBe(TOKEN);
    expect(h.chamadas).toEqual([{ organizationId: ORG, conversationId: CONV, provedor: "infinitepay", valorCents: 15000 }]);
  });

  it("⭐ auditoria do registro sem o segredo", async () => {
    await pedir();
    expect(h.auditorias).toHaveLength(1);
    expect(h.auditorias[0]).toMatchObject({ action: "pagamento.link_registrado", organizationId: ORG, resourceId: REC });
    expect(JSON.stringify(h.auditorias)).not.toContain(TOKEN);
  });

  it("⭐ módulo desligado: 404 e nada registrado", async () => {
    h.ligado = false;
    expect((await pedir()).status).toBe(404);
    expect(h.chamadas).toEqual([]);
  });

  it("⭐ instalação sem endereço https público: 503 ANTES de gravar (o aviso nunca chegaria)", async () => {
    for (const base of ["http://localhost:3000", "https://placeholder.invalid"]) {
      h.base = base;
      const r = await pedir();
      expect(r.status).toBe(503);
    }
    expect(h.chamadas).toEqual([]);
  });

  it("sem papel de agent: a resposta do RBAC, e nada registrado", async () => {
    h.autorizado = false;
    expect((await pedir()).status).toBe(403);
    expect(h.chamadas).toEqual([]);
  });

  it("corpo com campo a mais (o organization_id do corpo NUNCA vale): 400", async () => {
    const r = await pedir({ provedor: "infinitepay", valor_cents: 15000, organization_id: "outra" });
    expect(r.status).toBe(400);
    expect(h.chamadas).toEqual([]);
  });

  it.each([{ provedor: "outro", valor_cents: 100 }, { provedor: "infinitepay", valor_cents: 0 }])(
    "pedido inválido %j: 400",
    async (corpo) => {
      expect((await pedir(corpo)).status).toBe(400);
      expect(h.chamadas).toEqual([]);
    },
  );

  it.each(["12a", "USD", "brl"])("⭐ moeda %j: 400 e nada registrado (só BRL)", async (moeda) => {
    const r = await pedir({ provedor: "infinitepay", valor_cents: 15000, moeda });
    expect(r.status).toBe(400);
    expect(h.chamadas).toEqual([]);
  });

  it("controle: moeda BRL explícita registra", async () => {
    const r = await pedir({ provedor: "infinitepay", valor_cents: 15000, moeda: "BRL" });
    expect(r.status).toBe(201);
    expect(h.chamadas).toEqual([{ organizationId: ORG, conversationId: CONV, provedor: "infinitepay", valorCents: 15000, moeda: "BRL" }]);
  });

  it("conversa que não é uuid: 400", async () => {
    expect((await pedir(undefined, "nao-e-uuid")).status).toBe(400);
  });

  it("⭐ a conversa é lida com a SESSÃO de quem pede, pelo id e pela organização da sessão", async () => {
    await pedir();
    const leituras = h.sessao.cadeias.filter((c) => c.tabela === "conversations");
    expect(leituras).toHaveLength(1);
    const filtros = leituras[0]!.passos.filter((p) => p.metodo === "eq").map((p) => p.args);
    expect(filtros).toContainEqual(["id", CONV]);
    expect(filtros).toContainEqual(["organization_id", ORG]);
  });

  it("⭐ conversa que a sessão não enxerga (fora do escopo do atendente): 404 e nada gravado", async () => {
    h.leituraDaSessao = { data: null };
    const r = await pedir();
    expect(r.status).toBe(404);
    expect(h.chamadas).toEqual([]);
    expect(h.auditorias).toEqual([]);
  });

  it("leitura da conversa pela sessão falhou: 500 e nada gravado", async () => {
    h.leituraDaSessao = { error: { code: "XX000", message: "queda" } };
    expect((await pedir()).status).toBe(500);
    expect(h.chamadas).toEqual([]);
  });

  it("⭐ as mensagens de erro saem no idioma de quem pede", async () => {
    h.idioma = "es";
    const mensagem = async (r: Response) => ((await r.json()) as { error: { message: string } }).error.message;

    h.leituraDaSessao = { data: null };
    expect(await mensagem(await pedir())).toBe("Conversación no encontrada.");

    h.leituraDaSessao = { data: { id: CONV } };
    expect(await mensagem(await pedir({ provedor: "infinitepay", valor_cents: 15000, moeda: "USD" }))).toBe("Solicitud inválida.");

    h.resultado = { ok: false, code: "internal_error", message: "Não foi possível registrar o pagamento.", status: 500 };
    expect(await mensagem(await pedir())).toBe("No fue posible registrar el pago.");
  });

  it("recusa do registro (conversa de outra empresa): repassa o 404", async () => {
    h.resultado = { ok: false, code: "not_found", message: "Conversa não encontrada.", status: 404 };
    expect((await pedir()).status).toBe(404);
    expect(h.auditorias).toEqual([]);
  });
});

describe("empresa ucraniana", () => {
  beforeEach(() => {
    h.pais = "UA";
    h.resultado = { ...sucesso, recebimento: { ...sucesso.recebimento, provedor: "monobank", moeda: "UAH" } };
  });

  it("cria o link no monobank, em UAH, sem expor a URL do aviso", async () => {
    const r = await pedir({ valor_cents: 15000 });

    expect(r.status).toBe(201);
    const { data } = (await r.json()) as { data: Record<string, unknown> };
    expect(data.link_de_pagamento).toBe("https://pay.mbnk.biz/abc");
    expect(data).not.toHaveProperty("url_do_aviso");
    expect(h.chamadas).toEqual([
      { organizationId: ORG, conversationId: CONV, provedor: "monobank", valorCents: 15000, moeda: "UAH" },
    ]);
  });

  it("recusa a InfinitePay", async () => {
    expect((await pedir({ provedor: "infinitepay", valor_cents: 100 })).status).toBe(400);
    expect(h.chamadas).toEqual([]);
  });

  it("sem monobank conectado não registra nada", async () => {
    h.credencial = null;

    expect((await pedir({ valor_cents: 100 })).status).toBe(422);
    expect(h.chamadas).toEqual([]);
  });

  it("banco indisponível: 503 e nenhum link", async () => {
    h.link = { ok: false, motivo: "indisponivel" };

    expect((await pedir({ valor_cents: 100 })).status).toBe(503);
    expect(h.auditorias).toEqual([]);
  });
});

it("empresa brasileira não cobra pelo monobank", async () => {
  expect((await pedir({ provedor: "monobank", valor_cents: 100 })).status).toBe(400);
  expect(h.chamadas).toEqual([]);
});

describe("GET: há como gerar o link?", () => {
  const perguntar = () =>
    GET(new NextRequest(`http://localhost/api/v1/conversations/${CONV}/pagamentos`), {
      params: Promise.resolve({ id: CONV }),
    });
  const disponivel = async () => ((await (await perguntar()).json()) as { data: { disponivel: boolean } }).data.disponivel;

  it("sim com módulo ligado e conta conectada; não sem um dos dois", async () => {
    await expect(disponivel()).resolves.toBe(true);
    h.credencial = null;
    await expect(disponivel()).resolves.toBe(false);
    h.credencial = { token: "t" };
    h.ligado = false;
    await expect(disponivel()).resolves.toBe(false);
  });
});
