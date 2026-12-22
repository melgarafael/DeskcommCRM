// @vitest-environment node
/**
 * GET /api/v1/system/recados, e quem vê nas CINCO rotas (desenho: C8, C15).
 *
 * `podeVerRecados` é a real: o que varia é a pessoa e se o canal está ativo.
 * Quem não passa recebe 403 `forbidden` sem que nada de `lib/recados` seja
 * chamado — nem a leitura do painel (que pode buscar), nem escrita alguma.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as GuardaDePlatformAdmin from "@/lib/auth/requirePlatformAdmin";
import type { SupportContext } from "@/lib/impersonate/support";

const h = vi.hoisted(() => ({
  ativo: true,
  usuario: null as unknown,
  suporte: vi.fn(async (): Promise<Response | null> => null),
  escrita: vi.fn(async () => ({})),
  audit: vi.fn(),
  painel: vi.fn(),
  estreia: vi.fn(),
  preferencias: vi.fn(),
  faixa: vi.fn(),
  marcas: vi.fn(),
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.suporte }));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: async () => h.usuario }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof GuardaDePlatformAdmin>()),
  requirePlatformAdminEscrita: h.escrita,
}));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/recados/chaves", () => ({ canalAtivo: () => h.ativo }));
vi.mock("@/lib/branding/instalacao", () => ({ marcaDaInstalacaoOuErro: async () => null }));
vi.mock("@/lib/recados/painel", () => ({ lerPainelDosRecados: h.painel }));
vi.mock("@/lib/recados/acoes", () => ({
  registrarEventoDaEstreia: h.estreia,
  alterarPreferencias: h.preferencias,
  registrarEventoDaFaixa: h.faixa,
  marcarRecados: h.marcas,
}));

import { POST as estreia } from "./estreia/route";
import { POST as faixa } from "./faixa/route";
import { PATCH as marcas } from "./marcas/route";
import { PATCH as preferencias } from "./preferencias/route";
import { GET } from "./route";

const BASE = "http://localhost/api/v1/system/recados";
const pedido = (caminho: string, method: string, corpo?: unknown) =>
  new NextRequest(`${BASE}${caminho}`, {
    method,
    headers: { "x-request-id": "req-1" },
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
  });

const ROTAS: ReadonlyArray<readonly [string, () => Promise<Response>]> = [
  ["GET /", () => GET(pedido("", "GET"))],
  ["POST /estreia", () => estreia(pedido("/estreia", "POST", { evento: "aviso_exibido" }))],
  ["PATCH /preferencias", () => preferencias(pedido("/preferencias", "PATCH", { geral: false, origem: "configuracoes" }))],
  ["POST /faixa", () => faixa(pedido("/faixa", "POST", { evento: "exibida", ids: ["a"] }))],
  ["PATCH /marcas", () => marcas(pedido("/marcas", "PATCH", { marcas: { a: "visto" } }))],
];

const DONO = { id: "dono", is_platform_admin: true, platform_admin_scope: "full", support: null };
const sessaoDeSuporte = { id: "s", organization_id: "o", access_mode: "full", status: "active" } as unknown as SupportContext;

const PAINEL = {
  marca_propria: false,
  preferencias: {
    geral: true,
    avisos: true,
    oportunidades: false,
    travadas: { geral: false, avisos: false, oportunidades: false },
  },
  estreia: { apresentacao_vista: true, busca_liberada: true, ja_buscou: true },
  faixa: { tipo: "aviso", ids: ["versao-1-170"], avisos: 1, oportunidades: 0, desde: null },
  estado: { ultima_confirmacao: "2027-01-12T14:02:11.000Z", ultima_tentativa: "2027-01-12T14:02:11.000Z", situacao: "ok" },
  recados: [
    {
      id: "versao-1-170",
      tipo: "aviso",
      gravidade: "normal",
      titulo: "Versão 1.170",
      resumo: "Corrige o envio de mídia.",
      corpo: "Texto.",
      publicado_em: "2027-01-10T00:00:00.000Z",
      expira_em: "2027-02-10T00:00:00.000Z",
      visto: false,
    },
  ],
};

const nadaDeRecadosFoiChamado = () => {
  for (const f of [h.painel, h.estreia, h.preferencias, h.faixa, h.marcas, h.audit]) expect(f).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  h.ativo = true;
  h.usuario = DONO;
  h.suporte.mockResolvedValue(null);
  h.escrita.mockResolvedValue({});
  h.painel.mockResolvedValue(PAINEL);
});

describe("quem vê, nas cinco rotas", () => {
  const NAO_VEEM: ReadonlyArray<readonly [string, unknown]> = [
    ["atendente", { id: "u", is_platform_admin: false, platform_admin_scope: null, support: null }],
    ["admin de organização", { id: "u", is_platform_admin: false, platform_admin_scope: null, support: null, role: "admin" }],
    ["platform admin support_readonly", { ...DONO, platform_admin_scope: "support_readonly" }],
    ["dono em sessão de suporte", { ...DONO, support: sessaoDeSuporte }],
  ];

  for (const [rota, chamar] of ROTAS) {
    it.each(NAO_VEEM)(`${rota}: %s → 403 forbidden, nada lido nem gravado`, async (_quem, usuario) => {
      h.usuario = usuario;
      const res = await chamar();
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe("forbidden");
      expect(res.headers.get("X-Request-Id")).toBe("req-1");
      nadaDeRecadosFoiChamado();
    });

    it(`${rota}: canal dormente (sem chave) → 403 forbidden até para o dono`, async () => {
      h.ativo = false;
      const res = await chamar();
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe("forbidden");
      nadaDeRecadosFoiChamado();
    });

    it(`${rota}: sem sessão → 401 unauthenticated`, async () => {
      h.usuario = null;
      const res = await chamar();
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("unauthenticated");
      nadaDeRecadosFoiChamado();
    });
  }

  it.each(ROTAS.slice(1))("%s: a régua de escrita (MFA) recusa → 403 mfa_required, nada gravado", async (_rota, chamar) => {
    const { EscritaDePlatformAdminNegada } = await import("@/lib/auth/requirePlatformAdmin");
    h.escrita.mockRejectedValueOnce(new EscritaDePlatformAdminNegada("mfa_required"));
    const res = await chamar();
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("mfa_required");
    nadaDeRecadosFoiChamado();
  });

  it.each(ROTAS.slice(1))("%s: a guarda de suporte responde antes de tudo", async (_rota, chamar) => {
    h.suporte.mockResolvedValueOnce(new Response(null, { status: 403 }));
    const res = await chamar();
    expect(res.status).toBe(403);
    nadaDeRecadosFoiChamado();
  });
});

describe("GET /api/v1/system/recados", () => {
  it("o dono recebe o painel inteiro, sem cache e sem auditar", async () => {
    const res = await GET(pedido("", "GET"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: PAINEL });
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("X-Request-Id")).toBe("req-1");
    expect(h.painel).toHaveBeenCalledTimes(1);
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.escrita).not.toHaveBeenCalled();
  });

  it("leitura que falhou volta como 200 com situacao erro_interno (é o painel que diz)", async () => {
    h.painel.mockResolvedValueOnce({
      ...PAINEL,
      estado: { ultima_confirmacao: null, ultima_tentativa: null, situacao: "erro_interno" },
    });
    const res = await GET(pedido("", "GET"));
    expect(res.status).toBe(200);
    expect((await res.json()).data.estado.situacao).toBe("erro_interno");
    expect(h.audit).not.toHaveBeenCalled();
  });
});
