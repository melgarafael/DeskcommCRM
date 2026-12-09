/**
 * A CIDADE DO IP DE SAÍDA NO CARTÃO — issue #4916, F5.
 *
 * O cartão do proxy (`GET /api/v1/channel-sessions/[id]/proxy`) passa a devolver
 * a última saída MEDIDA do número: IP, cidade/UF/país e quando. O dado vem do
 * `metadata` do canal, gravado no clique do "Testar proxy" — o GET não chama
 * serviço nenhum, e é isso que impede a geolocalização de entrar no caminho
 * quente (abrir Conexões, receber mensagem, listar números).
 *
 * Cidade desconhecida chega como `null` e a tela diz "não identificada": o
 * cartão nunca completa o dado que falta com palpite.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { fail } from "@/lib/api/wrappers";
import { GET } from "@/app/api/v1/channel-sessions/[id]/proxy/route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/waha/client", () => ({ getWahaClient: vi.fn() }));

const org = "11111111-1111-4111-8111-111111111111";
const canal = "22222222-2222-4222-8222-222222222222";
const contexto = { params: Promise.resolve({ id: canal }) };
const req = () => new NextRequest(`http://localhost/api/v1/channel-sessions/${canal}/proxy`);

/** O proxy a que a medição pertence — o mesmo que o `beforeEach` grava no número. */
const VINCULO = { scheme: "http", servidor: "203.0.113.9:3128", usuario: "numero" };

let linha: Record<string, unknown>;
let settings: Record<string, unknown>;

function banco() {
  return {
    from: (tabela: string) => {
      const filtros: Record<string, unknown> = {};
      const alvo = () => (tabela === "organizations" ? { id: org, settings } : linha);
      const builder = {
        select: () => builder,
        update: () => builder,
        eq: (k: string, v: unknown) => { filtros[k] = v; return builder; },
        is: (k: string, v: unknown) => { filtros[k] = v; return builder; },
        maybeSingle: async () => {
          const alvoAtual = alvo() as Record<string, unknown>;
          const bate = Object.entries(filtros).every(([k, v]) => v === null || alvoAtual[k] === v);
          return { data: bate ? alvoAtual : null, error: null };
        },
      };
      return builder;
    },
  } as unknown as ReturnType<typeof createAdminClient>;
}

beforeEach(() => {
  vi.clearAllMocks();
  linha = {
    id: canal,
    organization_id: org,
    archived_at: null,
    metadata: {
      // Sem `senha`: a gravação simples (sem cifra) — o cartão não muda de forma
      // por causa do campo novo, e este teste não precisa da chave de cifra.
      proxy: { scheme: "http", servidor: "203.0.113.9:3128", usuario: "numero" },
    },
    waha_session_name: "owned",
    status: "WORKING",
  };
  settings = {};
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: org, idioma: "pt-BR" },
    org: { orgId: org, role: "admin" },
  } as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(createAdminClient).mockReturnValue(banco());
});

describe("a cidade do IP de saída no cartão do proxy (#4916, F5)", () => {
  it("devolve a última saída medida, com IP, cidade e instante", async () => {
    linha.metadata = {
      ...(linha.metadata as Record<string, unknown>),
      proxy_saida: {
        ip: "203.0.113.9",
        cidade: "Curitiba",
        uf: "Paraná",
        pais: "Brazil",
        em: "2026-12-08T01:02:03.000Z",
        ...VINCULO,
      },
    };

    const res = await GET(req(), contexto);
    expect(res.status).toBe(200);

    const corpo = await res.json();
    expect(corpo.data.saida).toEqual({
      ip: "203.0.113.9",
      cidade: "Curitiba",
      uf: "Paraná",
      pais: "Brazil",
      em: "2026-12-08T01:02:03.000Z",
      ...VINCULO,
    });
    // O cartão não ganha a senha por causa do campo novo.
    expect(corpo.data.efetivo).not.toHaveProperty("senha");
  });

  it("canal ainda não testado: `saida` é null — a tela não mostra cidade nenhuma", async () => {
    const corpo = await (await GET(req(), contexto)).json();

    expect(corpo.data.saida).toBeNull();
    expect(corpo.data.efetivo).toMatchObject({ servidor: "203.0.113.9:3128" });
  });

  it("cidade desconhecida chega como null, nunca como palpite", async () => {
    linha.metadata = {
      ...(linha.metadata as Record<string, unknown>),
      proxy_saida: { ip: "203.0.113.9", cidade: null, uf: null, pais: null, em: "2026-12-08T01:02:03.000Z", ...VINCULO },
    };

    const corpo = await (await GET(req(), contexto)).json();

    expect(corpo.data.saida).toEqual({
      ip: "203.0.113.9",
      cidade: null,
      uf: null,
      pais: null,
      em: "2026-12-08T01:02:03.000Z",
      ...VINCULO,
    });
  });

  it("trocar o proxy depois de medir: a medição antiga some do cartão", async () => {
    linha.metadata = {
      proxy: { scheme: "http", servidor: "198.51.100.20:3128", usuario: "numero" },
      proxy_saida: { ip: "203.0.113.9", cidade: "Curitiba", em: "2026-12-08T01:02:03.000Z", ...VINCULO },
    };

    const corpo = await (await GET(req(), contexto)).json();

    expect(corpo.data.efetivo).toMatchObject({ servidor: "198.51.100.20:3128" });
    expect(corpo.data.saida).toBeNull();
  });

  it("o proxy padrão da empresa mudou e o número herda: a medição antiga também some", async () => {
    linha.metadata = {
      proxy_saida: { ip: "203.0.113.9", cidade: "Curitiba", em: "2026-12-08T01:02:03.000Z", ...VINCULO },
    };
    settings = { proxy: { scheme: "http", servidor: "198.51.100.30:3128", usuario: "numero" } };

    const corpo = await (await GET(req(), contexto)).json();

    expect(corpo.data.origem).toBe("empresa");
    expect(corpo.data.saida).toBeNull();
  });

  it("metadata corrompido não derruba o cartão nem inventa cidade", async () => {
    linha.metadata = { ...(linha.metadata as Record<string, unknown>), proxy_saida: { cidade: "Curitiba" } };

    const res = await GET(req(), contexto);

    expect(res.status).toBe(200);
    expect((await res.json()).data.saida).toBeNull();
  });

  it("a leitura é da organização da sessão: o mesmo id em outra empresa não devolve nada", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: org, idioma: "pt-BR" },
      org: { orgId: canal, role: "admin" },
    } as Awaited<ReturnType<typeof requireRole>>);

    const res = await GET(req(), contexto);
    expect(res.status).toBe(404);
  });

  it("exige admin", async () => {
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: fail("forbidden", "Acesso negado.", 403) });

    expect((await GET(req(), contexto)).status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
