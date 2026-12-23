/**
 * `resolveAuthDual` com TOKEN DE MÓDULO (Spec 33, F3, tarefa 3).
 *
 * O que esta suíte prova no ponto único de aplicação:
 *  1. módulo + porta SEM área ⇒ 403 `module_area_not_granted`;
 *  2. consentido só em `contatos.leitura`: `GET /contacts` passa, `POST /contacts` e
 *     `GET /pipelines` dão 403;
 *  3. consentimento retirado entre duas chamadas ⇒ a segunda recusa (nada em cache);
 *  4. a área é conferida ANTES do escopo e do papel (a recusa de área vem mesmo com escopo certo);
 *  5. SEM módulo, nada muda: sessão e token de pessoa/agente não tocam o banco do módulo.
 *  6. ESCRITA consentida passa com o token REAL do módulo (só `mcp:read`, `role:viewer`): o escopo
 *     da porta é atendido pela decisão de área e modo (spec 33), e é isto que o token nunca teve;
 *  7. escrita fora do consentido, e poder separado (`conversations:write`, `config:write`), seguem
 *     recusados COM motivo, e a TENTATIVA vai para o audit (`authz.denied`) com token e módulo.
 */
import { generateKeyPairSync } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { emitirJwtDeContexto } from "@/lib/modulo/jwt-de-contexto";

import { resolveAuthDual } from "./auth-dual";
import { esquecerAtribuicoesDoModulo, metadataDaAtribuicaoDoModulo } from "@/lib/audit/atribuicao-do-modulo";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const chave = vi.hoisted(() => ({ pem: "" }));

vi.mock("@/lib/modulo/jwt-de-contexto", async () => {
  const actual = await vi.importActual<typeof import("@/lib/modulo/jwt-de-contexto")>(
    "@/lib/modulo/jwt-de-contexto",
  );
  return {
    ...actual,
    verificarJwtDeContexto: (jwt: string, esperado: Parameters<typeof actual.verificarJwtDeContexto>[1]) =>
      actual.verificarJwtDeContexto(jwt, { chavePem: chave.pem, ...esperado }),
  };
});

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({ session: true })) }));

const banco = vi.hoisted(() => ({
  linhas: {} as Record<string, Record<string, unknown> | null>,
  consultas: [] as string[],
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from(tabela: string) {
      banco.consultas.push(tabela);
      const c: Record<string, unknown> = {};
      c.select = () => c;
      c.eq = () => c;
      c.is = () => c;
      c.maybeSingle = async () => ({ data: banco.linhas[tabela] ?? null, error: null });
      return c;
    },
    // Acompanhamento de suporte: `true` = nenhuma restrição (o padrão da organização).
    rpc: async () => ({ data: true, error: null }),
  })),
}));

vi.mock("@/lib/mcp/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/mcp/auth")>("@/lib/mcp/auth");
  return { ...actual, validateBearerToken: vi.fn() };
});
const { validateBearerToken } = await import("@/lib/mcp/auth");
const { audit } = await import("@/lib/audit");

const ORG = "22222222-2222-4222-8222-222222222222";
const PESSOA = "33333333-3333-4333-8333-333333333333";
const TOKEN = "aaaaaaaa-1111-4111-8111-111111111111";
const INST = "cccccccc-3333-4333-8333-333333333333";
const USER_ID = "11111111-1111-4111-8111-111111111111";

const OPCOES = { requestId: "req-1", resource: "contacts", role: "viewer" as const, scope: "mcp:read" };

function req(metodo: string, caminho: string, contexto?: string) {
  return new NextRequest(`http://localhost${caminho}`, {
    method: metodo,
    headers: {
      authorization: "Bearer dsk_abc_def",
      ...(contexto !== undefined ? { "x-module-context": contexto } : {}),
    },
  });
}

function novaChavePem(): string {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

/** JWT de contexto REAL: só o relógio e a chave do host são de teste. */
async function jwt(): Promise<string> {
  const emitido = await emitirJwtDeContexto({
    pessoaId: PESSOA,
    organizationId: ORG,
    installationId: INST,
    chavePem: chave.pem,
  });
  return emitido!.jwt;
}

/**
 * O token como ele NASCE (`fn_module_issue_token`): `mcp:read`, `role:viewer` e o ator. Não há
 * `mcp:write` — era o fixture com escopo inventado que escondia o defeito da #5306.
 */
function moduloAutenticado(scopes = ["mcp:read", "role:viewer", "actor:module:acme/comanda"]) {
  vi.mocked(validateBearerToken).mockResolvedValue({
    organizationId: ORG,
    role: "viewer",
    actor: { type: "module", id: TOKEN, slug: "acme/comanda" },
    apiTokenId: TOKEN,
    scopes,
  });
}

const AREAS_DECLARADAS = [
  "area.contatos.leitura",
  "area.contatos.escrita",
  "area.funis.leitura",
  "area.conversas.escrita",
  "area.configuracao.leitura",
];

function pacote(
  consentidas: string[],
  declaradas: string[] = AREAS_DECLARADAS,
  papelDaPessoa: string | null = null,
) {
  banco.linhas = {
    api_tokens: { extension_installation_id: INST, module_slug: "acme/comanda", revoked_at: null },
    extension_installations: {
      publisher: "acme",
      name: "comanda",
      disabled_at: null,
      removed_at: null,
      extension_artifacts: {
        manifest: {
          profile: "connected",
          host_api: { min: 2, max: 2 },
          permissions: declaradas,
        },
      },
    },
    organization_extensions: { enabled: true, consented_areas: consentidas },
    user_organizations: papelDaPessoa ? { role: papelDaPessoa } : null,
  };
}

async function codigoDe(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

beforeEach(() => {
  vi.clearAllMocks();
  banco.consultas.length = 0;
  banco.linhas = {};
  chave.pem = chave.pem || novaChavePem();
  esquecerAtribuicoesDoModulo();
});

describe("resolveAuthDual — token de módulo", () => {
  it("consentido só em contatos.leitura: GET /contacts passa", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"]);
    const r = await resolveAuthDual(req("GET", "/api/v1/contacts"), OPCOES);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.organizationId).toBe(ORG);
      expect(r.actor.type).toBe("module");
      expect(r.via).toBe("token");
    }
  });

  it("consentido só em contatos.leitura: POST /contacts dá 403 (escrita sem permissão de escrita)", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"]);
    const r = await resolveAuthDual(req("POST", "/api/v1/contacts"), {
      ...OPCOES,
      role: "agent",
      scope: "mcp:write",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(403);
      expect(await codigoDe(r.response)).toBe("module_area_not_granted");
    }
  });

  it("consentido só em contatos.leitura: GET /pipelines dá 403 (outra área)", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"]);
    const r = await resolveAuthDual(req("GET", "/api/v1/pipelines"), OPCOES);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(403);
      expect(await codigoDe(r.response)).toBe("module_area_not_granted");
    }
  });

  it("porta SEM área dá 403 mesmo com tudo consentido", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura", "area.contatos.escrita", "area.funis.leitura"]);
    for (const [metodo, caminho] of [
      ["POST", "/api/v1/messages"],
      ["GET", "/api/v1/settings/api-tokens"],
      ["GET", "/api/v1/modulos"],
    ] as const) {
      const r = await resolveAuthDual(req(metodo, caminho), { ...OPCOES, scope: "mcp:write" });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.response.status).toBe(403);
        expect(await codigoDe(r.response)).toBe("module_area_not_granted");
      }
    }
  });

  it("a área vale ANTES do papel: viewer em rota que pede manager recusa por área, não por papel", async () => {
    moduloAutenticado();
    pacote([]);
    const r = await resolveAuthDual(req("GET", "/api/v1/contacts"), { ...OPCOES, role: "manager" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(await codigoDe(r.response)).toBe("module_area_not_granted");
  });

  it("com a área concedida, o papel e o escopo continuam valendo (viewer não vira manager)", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"]);
    const r = await resolveAuthDual(req("GET", "/api/v1/contacts"), { ...OPCOES, role: "manager" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(await codigoDe(r.response)).toBe("forbidden_role");
  });

  it("módulo desligado dá 403 module_disabled", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"]);
    banco.linhas.organization_extensions = { enabled: false, consented_areas: ["area.contatos.leitura"] };
    const r = await resolveAuthDual(req("GET", "/api/v1/contacts"), OPCOES);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(403);
      expect(await codigoDe(r.response)).toBe("module_disabled");
    }
  });

  it("consentimento retirado entre duas chamadas: a segunda recusa", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"]);
    const primeira = await resolveAuthDual(req("GET", "/api/v1/contacts"), OPCOES);
    expect(primeira.ok).toBe(true);

    pacote([]);
    const segunda = await resolveAuthDual(req("GET", "/api/v1/contacts"), OPCOES);
    expect(segunda.ok).toBe(false);
    if (!segunda.ok) expect(await codigoDe(segunda.response)).toBe("module_area_not_granted");
  });

  it("`portaModelo` da rota vale mais que o caminho", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"]);
    const r = await resolveAuthDual(req("GET", "/api/v1/contacts"), {
      ...OPCOES,
      portaModelo: "/api/v1/messages",
    });
    expect(r.ok).toBe(false);
  });
});

const ESCRITA = {
  requestId: "req-1",
  resource: "contacts",
  role: "agent" as const,
  scope: "mcp:write",
};

describe("resolveAuthDual — escrita de módulo (Spec 33)", () => {
  it("área de escrita consentida não basta sem PESSOA: o papel efetivo `viewer` ainda recusa", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura", "area.contatos.escrita"]);
    const r = await resolveAuthDual(req("POST", "/api/v1/contacts"), ESCRITA);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(await codigoDe(r.response)).toBe("forbidden_role");
    // A escrita que a área libera é provada com o JWT de contexto em `auth-dual-contexto.test.ts`.
  });

  it("escrita em área só de LEITURA: 403 `module_area_not_granted`, com motivo na resposta", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"]);
    const r = await resolveAuthDual(req("POST", "/api/v1/contacts"), ESCRITA);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(403);
      expect(await codigoDe(r.response)).toBe("module_area_not_granted");
    }
  });

  it("a tentativa recusada vai para o audit com o TOKEN do módulo e o módulo (nada em silêncio)", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"]);
    await resolveAuthDual(req("POST", "/api/v1/contacts"), ESCRITA);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "authz.denied",
        actorUserId: null,
        actorApiTokenId: TOKEN,
        organizationId: ORG,
        resourceType: "contacts",
        requestId: "req-1",
        metadata: expect.objectContaining({
          via: "module",
          motivo: "module_area_not_granted",
          metodo: "POST",
          porta: "/api/v1/contacts",
          escopo: "mcp:write",
          module: "acme/comanda",
        }),
      }),
    );
  });

  it("poder separado `conversations:write` continua exigido: 403 `forbidden_role` e tentativa registrada", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura", "area.contatos.escrita", "area.conversas.escrita"]);
    const r = await resolveAuthDual(req("POST", `/api/v1/conversations/${USER_ID}/close`), {
      requestId: "req-1",
      resource: "conversations",
      role: "agent",
      scope: "conversations:write",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(403);
      expect(await codigoDe(r.response)).toBe("forbidden_role");
    }
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "authz.denied",
        actorApiTokenId: TOKEN,
        resourceType: "conversations",
        metadata: expect.objectContaining({ motivo: "forbidden_role", escopo: "conversations:write" }),
      }),
    );
  });

  it("escopo de CONFIGURAÇÃO continua exigido do token: 403 `forbidden_role`", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura", "area.contatos.escrita", "area.configuracao.leitura"]);
    const r = await resolveAuthDual(req("POST", "/api/v1/contacts"), {
      ...ESCRITA,
      resource: "config",
      scope: "config:write",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(await codigoDe(r.response)).toBe("forbidden_role");
  });

  it("a dispensa do escopo é SÓ do módulo: token comum sem `mcp:write` continua recusado", async () => {
    vi.mocked(validateBearerToken).mockResolvedValue({
      organizationId: ORG,
      role: "agent",
      actor: { type: "api_token", id: "tok-2", role: "agent" },
      apiTokenId: "tok-2",
      scopes: ["mcp:read"],
    });
    const r = await resolveAuthDual(req("POST", "/api/v1/contacts"), ESCRITA);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(await codigoDe(r.response)).toBe("forbidden_role");
  });
});

describe("resolveAuthDual — sem módulo, nada muda", () => {
  it("token de agente e token de servidor não consultam o banco do módulo", async () => {
    pacote([]); // se fosse consultado, recusaria
    for (const actor of [
      { type: "ai_agent", id: "run-1", role: "agent", api_token_id: "tok-1" },
      { type: "api_token", id: "tok-2", role: "agent" },
    ] as const) {
      vi.mocked(validateBearerToken).mockResolvedValue({
        organizationId: ORG,
        role: "agent",
        actor,
        apiTokenId: "tok",
        scopes: ["mcp:read", "mcp:write"],
      });
      const r = await resolveAuthDual(req("POST", "/api/v1/messages"), {
        ...OPCOES,
        resource: "messages",
        role: "agent",
        scope: "mcp:write",
      });
      expect(r.ok).toBe(true);
    }
    expect(banco.consultas).toEqual([]);
  });

  it("sessão de navegador não consulta o banco do módulo", async () => {
    const user = {
      id: USER_ID,
      email: "a@example.com",
      full_name: null,
      avatar_url: null,
      is_platform_admin: false,
      idioma: "pt-BR" as const,
      organizations: [{ organization_id: ORG, organization_name: "Org", role: "agent" }],
    } as AuthUser;
    vi.mocked(requireRole).mockResolvedValue({ ok: true, user, org: { orgId: ORG, role: "agent" } } as never);
    const r = await resolveAuthDual(
      new NextRequest("http://localhost/api/v1/contacts", { method: "GET" }),
      OPCOES,
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.via).toBe("session");
    expect(banco.consultas).toEqual([]);
  });
});

/**
 * ATRIBUIÇÃO DO MÓDULO PARA O AUDIT DA MESMA REQUISIÇÃO (#5306).
 *
 * O rastro do módulo não é montado rota por rota: `resolveAuthDual` registra a atribuição (token,
 * módulo e pessoa do JWT) na ESCRITA de módulo aprovada, e o escritor de audit a colhe pelo
 * `requestId`. Estes casos provam o ponto de registro: a escrita aprovada registra, e leitura,
 * ator humano, escrita recusada e token comum não registram.
 */
describe("atribuição do módulo na escrita aprovada", () => {
  const escrita = {
    requestId: "req-atribuicao",
    resource: "contacts",
    role: "agent" as const,
    scope: "mcp:write",
  };

  it("escrita de módulo APROVADA registra token, módulo e pessoa do JWT", async () => {
    moduloAutenticado();
    pacote(["area.contatos.escrita"], AREAS_DECLARADAS, "manager");
    const r = await resolveAuthDual(req("POST", "/api/v1/contacts", await jwt()), escrita);
    expect(r.ok).toBe(true);

    expect(metadataDaAtribuicaoDoModulo(escrita.requestId, TOKEN)).toEqual({
      actor_api_token_id: TOKEN,
      module: "acme/comanda",
      person_id: PESSOA,
    });
  });

  it("o GET do mesmo módulo não registra nada (colheita é da escrita)", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"], AREAS_DECLARADAS, "manager");
    const r = await resolveAuthDual(
      req("GET", "/api/v1/contacts", await jwt()),
      { ...escrita, role: "viewer", scope: "mcp:read" },
    );
    expect(r.ok).toBe(true);
    expect(metadataDaAtribuicaoDoModulo(escrita.requestId, TOKEN)).toEqual({});
  });

  it("ator humano (sessão) não registra atribuição de módulo", async () => {
    const user = {
      id: USER_ID,
      email: "a@example.com",
      full_name: null,
      avatar_url: null,
      is_platform_admin: false,
      idioma: "pt-BR" as const,
      organizations: [{ organization_id: ORG, organization_name: "Org", role: "agent" }],
    } as AuthUser;
    vi.mocked(requireRole).mockResolvedValue({ ok: true, user, org: { orgId: ORG, role: "agent" } } as never);
    const r = await resolveAuthDual(
      new NextRequest("http://localhost/api/v1/contacts", { method: "POST" }),
      escrita,
    );
    expect(r.ok).toBe(true);
    expect(metadataDaAtribuicaoDoModulo(escrita.requestId, null)).toEqual({});
  });

  it("escrita RECUSADA não registra: a atribuição nasce só do que foi aprovado", async () => {
    moduloAutenticado();
    pacote(["area.contatos.leitura"], AREAS_DECLARADAS, "manager");
    const r = await resolveAuthDual(req("POST", "/api/v1/contacts", await jwt()), escrita);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(await codigoDe(r.response)).toBe("module_area_not_granted");
    expect(metadataDaAtribuicaoDoModulo(escrita.requestId, TOKEN)).toEqual({});
  });

  it("token comum (não módulo) não registra atribuição, mesmo escrevendo", async () => {
    vi.mocked(validateBearerToken).mockResolvedValue({
      organizationId: ORG,
      role: "agent",
      actor: { type: "api_token", id: "tok-2", role: "agent" },
      apiTokenId: "tok-2",
      scopes: ["mcp:read", "mcp:write"],
    });
    const r = await resolveAuthDual(req("POST", "/api/v1/messages"), {
      ...escrita,
      resource: "messages",
    });
    expect(r.ok).toBe(true);
    expect(metadataDaAtribuicaoDoModulo(escrita.requestId, "tok-2")).toEqual({});
  });
});
