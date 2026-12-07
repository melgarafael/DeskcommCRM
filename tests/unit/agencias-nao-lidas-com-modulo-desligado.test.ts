/**
 * #5794 — a autorização não lê `agencia_configuracoes` com o módulo `agencias`
 * DESLIGADO.
 *
 * Com o módulo desligado a RLS `fn_agencia_pode_gerir` já devolve vazio: a
 * consulta não podia mudar a resposta, mas era uma ida ao banco por requisição
 * autenticada (mais uma em cada prefetch e em cada chamada `/api/v1`). O gate de
 * módulo entra na PRIMEIRA linha de `agenciasQueAdministro`, ANTES da consulta.
 *
 * Este teste dirige o `loadAuthUser` de verdade e conta as leituras no dublê de
 * Supabase. O gate (`moduloLigadoComMemoPositivo`) é mockado PARCIALMENTE: o
 * vi.fn só conta as chamadas e delega para a implementação real, que continua
 * lendo `platform_config` (aqui, o dublê do cliente de SERVIÇO — o da sessão
 * recusa com 42501, como o banco) e memoizando por 30 s. Assim os dois lados
 * ficam provados no MESMO caminho:
 *
 *   - desligado: duas requisições seguidas → ZERO leituras de agência (a chave
 *     do módulo é relida a cada uma: um "desligado" memoizado negaria a
 *     delegação recém-concedida — #5802);
 *   - ligado: a leitura acontece (UMA na janela do memo) e a lista de
 *     `organization_id` volta como o banco devolveu;
 *   - ligar a chave depois de um "desligado": a requisição SEGUINTE já vê a
 *     agência (#5802);
 *   - erro de leitura: continua lista vazia, com o `logger.warn` de sempre.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const USER_ID = "11111111-1111-4111-8111-111111111111";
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
  membros: [] as { organization_id: string; role: string; organizations: unknown }[],
  agencias: [] as { organization_id: string }[],
  erroDeAgencia: null as null | { code: string; message: string },
  leiturasDeAgencia: 0,
  leiturasDePlatformConfig: 0,
  chamadasAoGate: 0,
};

function cookieDeSessao(): { name: string; value: string } {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const token = `${b64({ alg: "HS256" })}.${b64({ sub: USER_ID, exp: EXPIRACAO_DO_TOKEN_S })}.assinatura`;
  return {
    name: "sb-deskcomm-auth",
    value: `base64-${b64({ access_token: token, expires_at: EXPIRACAO_DO_TOKEN_S })}`,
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
        return cadeia(() => ({
          data: [
            { chave: "MODULO_AGENCIAS", valor: estado.moduloLigado ? "ligado" : "desligado" },
          ],
          error: null,
        }));
      }
      if (tabela === "modulos_instalados") {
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
        data: { user: { id: USER_ID, email: "agencia@example.com", user_metadata: {} } },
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

vi.mock("@/lib/instalacao/modulos", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/instalacao/modulos")>();
  return {
    ...real,
    // Só conta a chamada e delega para a implementação REAL: o memo de 30 s e a
    // leitura de `platform_config` continuam sendo os de produção, com o dublê
    // no lugar do banco. O controle dos dois lados é `estado.moduloLigado`.
    //
    // É o `...Positivo` de verdade (#5802): o memo do "desligado" negava a
    // delegação recém-concedida, e a asserção do caso "LIGAR a chave…" abaixo é
    // o que impede o `moduloLigadoComMemo` (que guarda os dois lados) de voltar.
    moduloLigadoComMemoPositivo: vi.fn(
      (
        db: Parameters<typeof real.moduloLigadoComMemoPositivo>[0],
        modulo: Parameters<typeof real.moduloLigadoComMemoPositivo>[1],
        agora?: number,
      ) => {
        estado.chamadasAoGate += 1;
        return real.moduloLigadoComMemoPositivo(db, modulo, agora);
      },
    ),
  };
});

const { esquecerTudo } = await import("@/lib/auth/cache-curto");
const { esquecerMemoDosModulos } = await import("@/lib/instalacao/modulos");
const { logger } = await import("@/lib/logger");
const { loadAuthUser } = await import("@/lib/auth/server");

beforeEach(() => {
  esquecerTudo();
  esquecerMemoDosModulos();
  relogio.agora = Date.UTC(2026, 11, 7, 11, 20, 0);
  vi.spyOn(Date, "now").mockImplementation(() => relogio.agora);
  cookieStore = [cookieDeSessao()];
  estado.moduloLigado = false;
  estado.membros = [
    { organization_id: ORG_ID, role: "admin", organizations: { display_name: "Acme", status: "active" } },
  ];
  estado.agencias = [{ organization_id: AGENCIA_A }, { organization_id: AGENCIA_B }];
  estado.erroDeAgencia = null;
  estado.leiturasDeAgencia = 0;
  estado.leiturasDePlatformConfig = 0;
  estado.chamadasAoGate = 0;
  vi.mocked(logger.warn).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  esquecerTudo();
  esquecerMemoDosModulos();
});

describe("agências na autorização só com o módulo ligado (#5794)", () => {
  it("DESLIGADO: duas requisições seguidas fazem ZERO leituras de agencia_configuracoes", async () => {
    const primeira = await loadAuthUser();
    const segunda = await loadAuthUser();

    // O alvo do #5794, primeiro: nenhuma ida a `agencia_configuracoes`.
    expect(estado.leiturasDeAgencia).toBe(0);
    // O contador enxerga o caminho: o gate foi perguntado nas duas requisições.
    expect(estado.chamadasAoGate).toBe(2);
    // O memo guarda SÓ o "ligado" (#5802): com a chave desligada, cada
    // requisição relê `platform_config` — duas leituras de UMA linha indexada,
    // em vez do "desligado" de 30 s que negava a delegação recém-concedida.
    // O que o #5794 cortou continua cortado: a tabela de agências, zero vezes.
    expect(estado.leiturasDePlatformConfig).toBe(2);
    expect(primeira?.agency_org_ids).toEqual([]);
    expect(segunda?.agency_org_ids).toEqual([]);
  });

  it("LIGADO: a leitura acontece a cada requisição e devolve os organization_id", async () => {
    estado.moduloLigado = true;

    const primeira = await loadAuthUser();
    // O que a RLS devolveria no dublê chega intacto à sessão, na primeira
    // requisição da janela: uma leitura de `agencia_configuracoes`.
    expect(primeira?.agency_org_ids).toEqual([AGENCIA_A, AGENCIA_B]);
    expect(estado.leiturasDeAgencia).toBe(1);

    // A lista NÃO VAZIA não é cacheada, de propósito: é poder de agência, e a
    // revogação pode vir de fora do processo (SQL, outra instância). A segunda
    // requisição relê a tabela — e o módulo continua vindo do memo, então
    // `platform_config` foi lido UMA vez.
    const segunda = await loadAuthUser();
    expect(segunda?.agency_org_ids).toEqual([AGENCIA_A, AGENCIA_B]);
    expect(estado.leiturasDeAgencia).toBe(2);
    expect(estado.leiturasDePlatformConfig).toBe(1);
  });

  it("LIGADO e sem agência: duas requisições seguidas fazem UMA leitura", async () => {
    estado.moduloLigado = true;
    estado.agencias = [];

    const primeira = await loadAuthUser();
    const segunda = await loadAuthUser();

    // O alvo do #5794 entre requisições: "não administro agência nenhuma" é o
    // caso de quase todo mundo, e é o único que se pode guardar sem abrir
    // janela — um "nenhuma" obsoleto só NEGA. Antes, cada navegação pagava uma
    // leitura para reconfirmar exatamente isso.
    expect(estado.leiturasDeAgencia).toBe(1);
    expect(primeira?.agency_org_ids).toEqual([]);
    expect(segunda?.agency_org_ids).toEqual([]);
  });

  it("LIGADO, sem agência e passada a janela: a leitura volta a acontecer", async () => {
    estado.moduloLigado = true;
    estado.agencias = [];

    await loadAuthUser();
    relogio.agora += 31_000;
    await loadAuthUser();

    expect(estado.leiturasDeAgencia).toBe(2);
  });

  it("DESLIGAR o módulo não muda o resultado: a mesma leitura, só que sem ida ao banco", async () => {
    estado.agencias = [{ organization_id: AGENCIA_A }];

    estado.moduloLigado = true;
    expect((await loadAuthUser())?.agency_org_ids).toEqual([AGENCIA_A]);
    const leiturasComModulo = estado.leiturasDeAgencia;

    esquecerTudo();
    esquecerMemoDosModulos();
    estado.leiturasDeAgencia = 0;
    estado.moduloLigado = false;

    expect((await loadAuthUser())?.agency_org_ids).toEqual([]);
    // Mesma régua de antes: com o módulo desligado quem responde "nenhuma" é o
    // gate, e a resposta é a mesma que a RLS daria — só não custa a consulta.
    expect(leiturasComModulo).toBe(1);
    expect(estado.leiturasDeAgencia).toBe(0);
  });

  it("LIGADO e passada a janela do memo: o gate relê o módulo", async () => {
    estado.moduloLigado = true;
    await loadAuthUser();
    relogio.agora += 31_000;
    await loadAuthUser();
    expect(estado.leiturasDePlatformConfig).toBe(2);
    expect(estado.leiturasDeAgencia).toBe(2);
  });

  it("LIGAR a chave depois de um 'desligado' no memo vale na requisição SEGUINTE (#5802)", async () => {
    // A cena do e2e que pegou isto (tests/e2e/agencias-organizacoes.spec.ts):
    // a pessoa dona abre qualquer tela com o módulo DESLIGADO — o memo de 30 s
    // grava `false`; a chave é ligada em `platform_config`; e a requisição
    // seguinte, a da agência que acabou de entrar, precisa ver a lista. Um
    // "desligado" memoizado NEGA poder recém-concedido: `agency_org_ids` volta
    // vazio, `TenantSwitcher` devolve `null` (uma organização e nenhuma
    // agência), e a tela fica sem "Gerenciar organizações" até o memo expirar.
    await loadAuthUser();
    expect(estado.chamadasAoGate).toBe(1);

    estado.moduloLigado = true;
    const usuario = await loadAuthUser();

    expect(usuario?.agency_org_ids).toEqual([AGENCIA_A, AGENCIA_B]);
  });

  it("erro na leitura continua virando lista vazia, com o logger.warn de antes", async () => {
    estado.moduloLigado = true;
    estado.erroDeAgencia = { code: "PGRST002", message: "name resolution failed" };

    const usuario = await loadAuthUser();

    expect(usuario?.agency_org_ids).toEqual([]);
    expect(estado.leiturasDeAgencia).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      "[auth] agências da pessoa: leitura falhou — tratando como nenhuma",
      { code: "PGRST002", message: "name resolution failed" },
    );
  });
});
