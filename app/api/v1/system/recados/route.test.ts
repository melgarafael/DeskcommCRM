// @vitest-environment node
/**
 * GET /api/v1/system/recados, e a régua de CADA rota e evento (desenho: C8, C12, C15).
 *
 * `podeVerRecados` é a real: o que varia é a pessoa e se o canal está ativo.
 * Quem não passa recebe 403 `forbidden` sem que nada de `lib/recados` seja
 * chamado — nem a leitura do painel (que pode buscar), nem escrita alguma.
 *
 * Três usos, duas réguas: a LEITURA e o REGISTRO do que a tela mostrou cobram a
 * régua de sessão das telas (`mfaEmDivida`: código provado ou aparelho confiável
 * — o dono navega pelo aparelho confiável, e o registro é o que faz as 24 h da
 * estreia e o "uma vez por recado" valerem); a ESCOLHA de quem administra cobra
 * a régua de escrita de platform admin.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as GuardaDePlatformAdmin from "@/lib/auth/requirePlatformAdmin";
import type { SupportContext } from "@/lib/impersonate/support";

const h = vi.hoisted(() => ({
  ativo: true,
  usuario: null as unknown,
  divida: false,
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
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: async () => h.usuario, mfaEmDivida: async () => h.divida }));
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

type Pedido = readonly [nome: string, chamar: () => Promise<Response>, lib: () => typeof h.painel];

const LEITURA: readonly Pedido[] = [["GET /", () => GET(pedido("", "GET")), () => h.painel]];

/** O que a tela mostrou. Sem prova do segundo fator: a régua é a da leitura. */
const REGISTRO: readonly Pedido[] = [
  ...(["aviso_exibido", "estreia_fechada", "apresentacao_aberta"] as const).map(
    (evento): Pedido => [`POST /estreia ${evento}`, () => estreia(pedido("/estreia", "POST", { evento })), () => h.estreia],
  ),
  ...(["exibida", "encerrada"] as const).map(
    (evento): Pedido => [`POST /faixa ${evento}`, () => faixa(pedido("/faixa", "POST", { evento, ids: ["a"] })), () => h.faixa],
  ),
  ...(["visto", "dispensado"] as const).map(
    (marca): Pedido => [`PATCH /marcas ${marca}`, () => marcas(pedido("/marcas", "PATCH", { marcas: { a: marca } })), () => h.marcas],
  ),
];

/** O que quem administra escolhe. Cobra a régua de escrita de platform admin. */
const ESCOLHA: readonly Pedido[] = [
  [
    "PATCH /preferencias",
    () => preferencias(pedido("/preferencias", "PATCH", { geral: false, origem: "configuracoes" })),
    () => h.preferencias,
  ],
  ["POST /estreia pediu_para_ver", () => estreia(pedido("/estreia", "POST", { evento: "pediu_para_ver" })), () => h.estreia],
];

const ESCRITAS = [...REGISTRO, ...ESCOLHA];
const ROTAS = [...LEITURA, ...ESCRITAS];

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
  h.divida = false;
  h.suporte.mockResolvedValue(null);
  h.escrita.mockResolvedValue({});
  h.painel.mockResolvedValue(PAINEL);
  h.estreia.mockResolvedValue({ ok: true, gravou: true });
  h.faixa.mockResolvedValue({ ok: true, mudou: true, ids: ["a"] });
  h.marcas.mockResolvedValue({ ok: true, mudou: true, aplicadas: { a: "visto" } });
  h.preferencias.mockResolvedValue({ ok: true, de: PAINEL.preferencias, para: PAINEL.preferencias, pediuParaVer: false });
});

describe("quem vê, em toda rota e evento", () => {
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

    it(`${rota}: sessão que ainda deve a verificação em duas etapas → 403 mfa_required, nada lido nem gravado`, async () => {
      h.divida = true;
      const res = await chamar();
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe("mfa_required");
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

  it.each(ESCRITAS)("%s: a guarda de suporte responde antes de tudo", async (_rota, chamar) => {
    h.suporte.mockResolvedValueOnce(new Response(null, { status: 403 }));
    const res = await chamar();
    expect(res.status).toBe(403);
    nadaDeRecadosFoiChamado();
  });
});

describe("a régua de cada rota e evento", () => {
  const recusarPor = async (codigo: "mfa_required" | "forbidden_scope") => {
    const { EscritaDePlatformAdminNegada } = await import("@/lib/auth/requirePlatformAdmin");
    h.escrita.mockRejectedValue(new EscritaDePlatformAdminNegada(codigo));
  };

  it.each([...LEITURA, ...REGISTRO])(
    "%s: passa com a sessão que deve o código (dispositivo confiável), sem consultar a régua estrita",
    async (_rota, chamar, lib) => {
      await recusarPor("mfa_required");
      const res = await chamar();
      expect(res.status).toBe(200);
      expect(lib()).toHaveBeenCalledTimes(1);
      expect(h.escrita).not.toHaveBeenCalled();
    },
  );

  it.each(ESCOLHA)("%s: sessão que deve o código → 403 mfa_required, nada gravado", async (_rota, chamar) => {
    await recusarPor("mfa_required");
    const res = await chamar();
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("mfa_required");
    expect(res.headers.get("X-Request-Id")).toBe("req-1");
    nadaDeRecadosFoiChamado();
  });

  it.each(ESCOLHA)("%s: a régua estrita recusa o escopo → 403 forbidden_scope, nada gravado", async (_rota, chamar) => {
    await recusarPor("forbidden_scope");
    const res = await chamar();
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden_scope");
    nadaDeRecadosFoiChamado();
  });

  it.each(ESCOLHA)("%s: com o código provado → 200, pela régua estrita", async (_rota, chamar, lib) => {
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(h.escrita).toHaveBeenCalledTimes(1);
    expect(lib()).toHaveBeenCalledTimes(1);
  });

  it("controle: toda rota e todo evento do contrato estão numa das três listas", async () => {
    const { EVENTOS_DA_ESTREIA } = await import("@/lib/recados/estreia");
    const nomes = ROTAS.map(([nome]) => nome);
    for (const evento of EVENTOS_DA_ESTREIA) expect(nomes).toContain(`POST /estreia ${evento}`);
    expect(new Set(nomes).size).toBe(nomes.length);
    expect(nomes).toHaveLength(1 + 7 + 2);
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
