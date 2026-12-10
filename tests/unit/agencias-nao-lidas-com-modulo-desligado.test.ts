/**
 * #5794/#5802 — a autorização não lê `agencia_configuracoes` com o módulo
 * `agencias` DESLIGADO, e a resposta (com o GATE dentro) atravessa a sessão.
 *
 * Com o módulo desligado a RLS `fn_agencia_pode_gerir` já devolve vazio: a
 * consulta não podia mudar a resposta, mas era uma ida ao banco por requisição
 * autenticada (mais uma em cada prefetch e em cada chamada `/api/v1`).
 *
 * O gate de módulo começou FORA do cache, na primeira linha de
 * `agenciasQueAdministro`, e isso DOBROU a contagem de idas ao PostgREST com o
 * módulo desligado — o padrão de toda instalação —, que é a régua do #5794:
 * `moduloLigado` passa por `modulosLigados`, que lê `platform_config` E
 * `modulos_instalados`. Agora o gate é a primeira coisa do `carregar` do
 * `comCacheCurto`: a chave do cache é por SESSÃO, então a resposta inteira
 * ("as agências desta pessoa", ou "nenhuma porque o módulo está desligado")
 * vale 30 s — e a agência que entra numa sessão NOVA lê a chave na hora (a
 * cena do e2e do #5802).
 *
 * Este teste dirige o `loadAuthUser` de verdade e conta as leituras no dublê de
 * Supabase, requisição por requisição:
 *
 *   - desligado: três requisições da MESMA sessão → 2 idas (uma leitura de
 *     `platform_config` + uma de `modulos_instalados`), nenhuma a
 *     `agencia_configuracoes`;
 *   - ligado: a lista certa volta, e a lista NÃO VAZIA continua não sendo
 *     guardada (a revogação pode vir de fora do processo);
 *   - sessão nova depois de LIGAR a chave: vê a lista na hora;
 *   - erro de leitura da chave: o login NÃO cai, nada é guardado e a
 *     requisição seguinte já vê a agência (erro não é "desligado");
 *   - cada pessoa e cada sessão veem a própria lista.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "55555555-5555-4555-8555-555555555555";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const AGENCIA_A = "33333333-3333-4333-8333-333333333333";
const AGENCIA_B = "44444444-4444-4444-8444-444444444444";

const relogio = { agora: Date.UTC(2026, 11, 7, 11, 20, 0) };
const EXPIRACAO_DO_TOKEN_S = Math.floor(relogio.agora / 1000) + 3600;

/** O jar de cookies da requisição. */
let cookieStore: { name: string; value: string }[] = [];

const estado = {
  /** A chave `MODULO_AGENCIAS` em `platform_config`: é o que o gate consulta. */
  moduloLigado: false,
  /** Falha de leitura na chave do módulo (cliente de SERVIÇO). */
  erroNaChave: null as null | { code: string; message: string },
  /** Quem está logado nesta requisição. */
  usuarioAtual: USER_A,
  membros: [] as { organization_id: string; role: string; organizations: unknown }[],
  agencias: [] as { organization_id: string }[],
  erroDeAgencia: null as null | { code: string; message: string },
  leiturasDeAgencia: 0,
  leiturasDePlatformConfig: 0,
  leiturasDeModulosInstalados: 0,
};

const totalDeIdas = () =>
  estado.leiturasDeAgencia + estado.leiturasDePlatformConfig + estado.leiturasDeModulosInstalados;

/**
 * Um cookie de sessão válido e DISTINTO por `sessao` — a chave do cache curto é
 * o hash dos cookies, e é assim que "sessão nova" (a agência que acabou de
 * entrar) se separa de "sessão já aberta".
 */
function cookieDeSessao(sessao = 0): { name: string; value: string } {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const exp = EXPIRACAO_DO_TOKEN_S + sessao;
  const token = `${b64({ alg: "HS256" })}.${b64({ sub: estado.usuarioAtual, exp, s: sessao })}.assinatura`;
  return {
    name: "sb-deskcomm-auth",
    value: `base64-${b64({ access_token: token, expires_at: exp })}`,
  };
}

function cadeia(resultado: () => unknown) {
  const elo = {
    select: () => elo,
    eq: () => elo,
    in: () => elo,
    is: () => elo,
    order: () => elo,
    not: () => elo,
    maybeSingle: async () => resultado(),
    then: (resolver: (v: unknown) => unknown) => Promise.resolve(resultado()).then(resolver),
  };
  return elo;
}

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nome: string) => cookieStore.find((c) => c.name === nome),
    getAll: () => cookieStore,
    set: () => {},
    delete: () => {},
  }),
  headers: async () => ({ get: () => null }),
}));

vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("redirect");
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// A chave do módulo mora em `platform_config`/`modulos_instalados`, que o
// baseline revoga de `authenticated`: o gate só a enxerga pelo cliente de
// SERVIÇO. É por isso que as duas tabelas respondem aqui, e não na sessão.
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela === "platform_config") {
        estado.leiturasDePlatformConfig += 1;
        return cadeia(() =>
          estado.erroNaChave
            ? { data: null, error: estado.erroNaChave }
            : {
                data: [
                  { chave: "MODULO_AGENCIAS", valor: estado.moduloLigado ? "ligado" : "desligado" },
                ],
                error: null,
              },
        );
      }
      if (tabela === "modulos_instalados") {
        // `agencias` é módulo de FLAG: esta leitura NÃO decide a resposta dele,
        // mas sai da mesma consulta de `modulosLigados` (régua única do repo),
        // e é contada para a tabela de idas do PR.
        estado.leiturasDeModulosInstalados += 1;
        return cadeia(() => ({ data: [], error: null }));
      }
      return cadeia(() => ({ data: null, error: null }));
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({
        data: {
          user: { id: estado.usuarioAtual, email: "agencia@example.com", user_metadata: {} },
        },
        error: null,
      }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal2" } }),
      },
    },
    from: (tabela: string) => {
      if (tabela === "agencia_configuracoes") {
        estado.leiturasDeAgencia += 1;
        return cadeia(() => ({ data: estado.agencias, error: estado.erroDeAgencia }));
      }
      // Como o banco real: `revoke all ... from anon, authenticated`. Um gate
      // que lesse com a sessão diria "desligado" sempre, e os casos LIGADO
      // abaixo ficariam vermelhos — é a guarda dessa regressão.
      if (tabela === "platform_config" || tabela === "modulos_instalados") {
        return cadeia(() => ({
          data: null,
          error: { code: "42501", message: `permission denied for table ${tabela}` },
        }));
      }
      if (tabela === "user_organizations") {
        return cadeia(() => ({ data: estado.membros, error: null }));
      }
      return cadeia(() => ({ data: null, error: null }));
    },
    rpc: async (fn: string) => {
      if (fn === "fn_user_role_in_org") return { data: "admin", error: null };
      if (fn === "fn_support_context") return { data: null, error: null };
      return { data: true, error: null };
    },
  }),
}));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const { esquecerTudo } = await import("@/lib/auth/cache-curto");
const { esquecerMemoDosModulos } = await import("@/lib/instalacao/modulos");
const { logger } = await import("@/lib/logger");
const { loadAuthUser } = await import("@/lib/auth/server");

beforeEach(() => {
  esquecerTudo();
  esquecerMemoDosModulos();
  relogio.agora = Date.UTC(2026, 11, 7, 11, 20, 0);
  vi.spyOn(Date, "now").mockImplementation(() => relogio.agora);
  estado.usuarioAtual = USER_A;
  cookieStore = [cookieDeSessao(0)];
  estado.moduloLigado = false;
  estado.erroNaChave = null;
  estado.membros = [
    { organization_id: ORG_ID, role: "admin", organizations: { display_name: "Acme", status: "active" } },
  ];
  estado.agencias = [{ organization_id: AGENCIA_A }, { organization_id: AGENCIA_B }];
  estado.erroDeAgencia = null;
  estado.leiturasDeAgencia = 0;
  estado.leiturasDePlatformConfig = 0;
  estado.leiturasDeModulosInstalados = 0;
  vi.mocked(logger.warn).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  esquecerTudo();
  esquecerMemoDosModulos();
});

describe("agências na autorização: gate dentro do cache curto (#5794/#5802)", () => {
  it("DESLIGADO: três requisições da mesma sessão fazem 2 idas (não 6) e zero leituras de agência", async () => {
    const um = await loadAuthUser();
    const dois = await loadAuthUser();
    const tres = await loadAuthUser();

    // O alvo do #5794: nenhuma ida a `agencia_configuracoes`.
    expect(estado.leiturasDeAgencia).toBe(0);
    // O alvo do #5802: o gate também está DENTRO do cache. Sem isso, cada
    // requisição pagava `platform_config` + `modulos_instalados` (6 em três).
    expect(totalDeIdas()).toBe(2);
    expect(estado.leiturasDePlatformConfig).toBe(1);
    // `agencias` é módulo de FLAG: `modulos_instalados` não decide a resposta,
    // mas é uma das duas leituras de `modulosLigados` — 1 por sessão, não 3.
    expect(estado.leiturasDeModulosInstalados).toBe(1);
    for (const usuario of [um, dois, tres]) expect(usuario?.agency_org_ids).toEqual([]);
  });

  it("DESLIGADO: passada a janela de 30 s, o gate é perguntado de novo (2 idas por janela)", async () => {
    await loadAuthUser();
    expect(totalDeIdas()).toBe(2);

    relogio.agora += 31_000;
    await loadAuthUser();

    expect(totalDeIdas()).toBe(4);
    expect(estado.leiturasDeAgencia).toBe(0);
  });

  it("LIGADO: devolve a lista certa e a lista NÃO VAZIA não é guardada", async () => {
    estado.moduloLigado = true;

    const primeira = await loadAuthUser();
    expect(primeira?.agency_org_ids).toEqual([AGENCIA_A, AGENCIA_B]);
    expect(estado.leiturasDeAgencia).toBe(1);
    expect(estado.leiturasDePlatformConfig).toBe(1);

    // A lista não vazia é poder de agência: a revogação pode vir de fora do
    // processo, então a segunda requisição relê a tabela. O gate, esse, fica no
    // memo positivo (0 leituras novas) — é o ganho do caminho quente.
    const segunda = await loadAuthUser();
    expect(segunda?.agency_org_ids).toEqual([AGENCIA_A, AGENCIA_B]);
    expect(estado.leiturasDeAgencia).toBe(2);
    expect(estado.leiturasDePlatformConfig).toBe(1);
  });

  it("sessão NOVA vê a chave ligada na hora — a cena do e2e do #5802", async () => {
    // A pessoa dona abre uma tela com o módulo DESLIGADO: a sessão dela guarda
    // "nenhuma agência" por 30 s.
    await loadAuthUser();
    expect(estado.leiturasDePlatformConfig).toBe(1);

    // A chave é LIGADA (`platform_config`) e a agência entra numa sessão nova.
    estado.moduloLigado = true;
    cookieStore = [cookieDeSessao(1)];

    const agencia = await loadAuthUser();
    expect(agencia?.agency_org_ids).toEqual([AGENCIA_A, AGENCIA_B]);
    // A chave do cache é por SESSÃO: não houve janela de espera nenhuma.
    expect(estado.leiturasDePlatformConfig).toBe(2);
  });

  it("sessão já aberta: LIGAR a chave vale dentro dos 30 s (custo declarado no PR)", async () => {
    await loadAuthUser();
    estado.moduloLigado = true;

    // Mesma sessão, dentro da janela: continua "nenhuma"...
    expect((await loadAuthUser())?.agency_org_ids).toEqual([]);
    // ...e passados os 30 s a lista aparece, sem trocar de sessão.
    relogio.agora += 31_000;
    expect((await loadAuthUser())?.agency_org_ids).toEqual([AGENCIA_A, AGENCIA_B]);
  });

  it("ERRO na leitura da chave: o login não cai, nada é guardado e a próxima requisição já vê a agência", async () => {
    estado.moduloLigado = true;
    estado.erroNaChave = { code: "57014", message: "canceling statement due to statement timeout" };

    const usuario = await loadAuthUser();

    // Falha = lista vazia; a sessão continua de pé.
    expect(usuario).not.toBeNull();
    expect(usuario?.agency_org_ids).toEqual([]);
    // Nenhuma leitura de agência: o gate barrou antes (erro = não sei).
    expect(estado.leiturasDeAgencia).toBe(0);

    // O erro NÃO foi guardado como "desligado": a requisição seguinte, com a
    // leitura sã, já vê a agência — sem esperar os 30 s.
    estado.erroNaChave = null;
    const seguinte = await loadAuthUser();
    expect(seguinte?.agency_org_ids).toEqual([AGENCIA_A, AGENCIA_B]);
    expect(estado.leiturasDePlatformConfig).toBe(2);
  });

  it("ERRO na leitura de agencia_configuracoes: lista vazia, logger.warn e nada guardado", async () => {
    estado.moduloLigado = true;
    estado.erroDeAgencia = { code: "PGRST002", message: "name resolution failed" };

    const usuario = await loadAuthUser();
    expect(usuario?.agency_org_ids).toEqual([]);
    expect(estado.leiturasDeAgencia).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      "[auth] agências da pessoa: leitura falhou — tratando como nenhuma",
      { code: "PGRST002", message: "name resolution failed" },
    );

    // Erro é incidente, não estado: a próxima requisição relê a tabela.
    estado.erroDeAgencia = null;
    expect((await loadAuthUser())?.agency_org_ids).toEqual([AGENCIA_A, AGENCIA_B]);
    expect(estado.leiturasDeAgencia).toBe(2);
  });

  it("cada pessoa e cada sessão veem a PRÓPRIA lista (A não herda o estado de B)", async () => {
    estado.moduloLigado = true;

    estado.usuarioAtual = USER_A;
    estado.agencias = [{ organization_id: AGENCIA_A }];
    cookieStore = [cookieDeSessao(0)];
    expect((await loadAuthUser())?.agency_org_ids).toEqual([AGENCIA_A]);

    estado.usuarioAtual = USER_B;
    estado.agencias = [{ organization_id: AGENCIA_B }];
    cookieStore = [cookieDeSessao(1)];
    expect((await loadAuthUser())?.agency_org_ids).toEqual([AGENCIA_B]);
  });
});
