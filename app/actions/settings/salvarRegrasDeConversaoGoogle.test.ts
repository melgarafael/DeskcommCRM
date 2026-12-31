import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  upsert: vi.fn(),
  update: vi.fn(),
  audit: vi.fn(),
  pode: vi.fn(),
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({ id: "ator" }),
  resolveActiveOrg: async () => ({ orgId: "org-sessao" }),
  mfaEmDivida: async () => false,
}));
vi.mock("@/lib/auth/pode-administrar-empresa", () => ({ podeAdministrarEmpresa: mocks.pode }));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: () => null }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/http/ip-do-cliente", () => ({ ipDoCliente: () => null }));

import { salvarRegrasDeConversaoGoogle } from "./salvarRegrasDeConversaoGoogle";

const stage = "11111111-1111-4111-8111-111111111111";
const regra = {
  stage_id: stage,
  enabled: true,
  label: "Contato",
  google_action_id: "42",
  category: "CONTACT" as const,
  included_in_conversions: true,
  channel: "todos" as const,
};
let consultas: Array<{
  tabela: string;
  filtros: Record<string, unknown>;
  campos?: string;
  operacao?: "update";
  naoNulo?: string;
}>;
let existentes: Array<Record<string, unknown>>;
/** A linha de `ad_platform_connections`: a autorização NATIVA de conversões. */
let conexao: { google_customer_id: string | null; google_login_customer_id: string | null } | null;

beforeEach(() => {
  vi.clearAllMocks();
  consultas = [];
  conexao = { google_customer_id: "123-456-7890", google_login_customer_id: null };
  existentes = [
    {
      id: "antiga",
      stage_id: stage,
      event_name: "QualifiedLead",
      label: "Legado",
      google_action_id: "1",
      google_customer_id: null,
    },
  ];
  mocks.pode.mockReturnValue(true);
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.admin.mockReturnValue({
    from: (tabela: string) => {
      const filtros: Record<string, unknown> = {};
      const consulta: (typeof consultas)[number] = { tabela, filtros };
      consultas.push(consulta);
      const q = {
        select: (campos: string) => {
          consulta.campos = campos;
          return q;
        },
        eq: (k: string, v: unknown) => {
          filtros[k] = v;
          return q;
        },
        not: (k: string) => {
          consulta.naoNulo = k;
          return q;
        },
        in: (k: string, v: unknown) => {
          filtros[k] = v;
          return Promise.resolve({ data: [{ id: stage }], error: null });
        },
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({
            data: existentes,
            error: null,
          }).then(resolve),
        maybeSingle: async () =>
          tabela === "ad_platform_connections"
            ? { data: conexao, error: null }
            : { data: { google_customer_id: "123-456-7890" }, error: null },
        upsert: mocks.upsert,
        update: (v: unknown) => {
          consulta.operacao = "update";
          mocks.update(v);
          return q;
        },
      };
      return q;
    },
  });
});

describe("regras Google por etapa e destino", () => {
  it("permite duas contas na etapa, preserva a identidade do evento e desliga só a chave que saiu", async () => {
    // O fixture da main, sem MCC: a segunda conta grava. Ela não é a conta da
    // conexão, então volta um aviso para conferir o acesso — e não uma recusa.
    expect(
      await salvarRegrasDeConversaoGoogle([
        { ...regra, google_customer_id: "1234567890" },
        { ...regra, google_customer_id: "111-222-3333", google_action_id: "77" },
      ]),
    ).toEqual({ ok: true, avisos: [{ conta: "1112223333", envio: "1234567890", mcc: null }] });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          organization_id: "org-sessao",
          event_name: "QualifiedLead",
          google_customer_id: "1234567890",
          google_login_customer_id: null,
        }),
        expect.objectContaining({
          organization_id: "org-sessao",
          event_name: "QualifiedLead",
          google_customer_id: "1112223333",
          google_action_id: "77",
        }),
      ],
      { onConflict: "organization_id,stage_id,google_customer_id" },
    );
    expect(consultas.find((c) => c.tabela === "google_ads_conversion_rules" && c.operacao === "update")?.filtros.id)
      .toEqual(["antiga"]);
    expect(
      consultas.every(
        (c) => c.filtros.organization_id === "org-sessao" || Object.keys(c.filtros).length === 0,
      ),
    ).toBe(true);
    expect(consultas.map((c) => c.tabela)).not.toContain("google_ads_reporting_accounts");
  });

  it("recusa duas regras para o mesmo destino normalizado antes de acessar o banco", async () => {
    expect(
      await salvarRegrasDeConversaoGoogle([
        { ...regra, google_customer_id: "111-222-3333" },
        { ...regra, google_customer_id: "1112223333" },
      ]),
    ).toMatchObject({ ok: false, error: "validation_failed" });
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it("pausa a regra legada sem rede externa nem credencial de Google Ads", async () => {
    expect(await salvarRegrasDeConversaoGoogle([{ ...regra, enabled: false }])).toEqual({
      ok: true,
    });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          enabled: false,
          google_customer_id: null,
          google_login_customer_id: null,
        }),
      ],
      expect.anything(),
    );
    expect(consultas.map((c) => c.tabela)).toEqual([
      "google_ads_conversion_rules",
      "google_ads_conversion_rules",
    ]);
  });

  it("rejeita global A mais explícita A antes de qualquer escrita, consultando só o ID nativo scoped", async () => {
    expect(
      await salvarRegrasDeConversaoGoogle([
        regra,
        { ...regra, google_customer_id: "1234567890", google_action_id: "77" },
      ]),
    ).toMatchObject({ ok: false, error: "validation_failed" });
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(consultas.filter((c) => c.tabela === "ad_platform_connections")).toEqual([
      {
        tabela: "ad_platform_connections",
        campos: "google_customer_id, google_login_customer_id",
        filtros: { organization_id: "org-sessao", platform: "google_ads" },
        naoNulo: "google_refresh_token_encrypted",
      },
    ]);
  });

  it("aceita global A mais explícita B na mesma etapa", async () => {
    expect(
      await salvarRegrasDeConversaoGoogle([
        regra,
        { ...regra, google_customer_id: "1112223333", google_action_id: "77" },
      ]),
    ).toEqual({ ok: true, avisos: [{ conta: "1112223333", envio: "1234567890", mcc: null }] });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({ google_customer_id: null }),
        expect.objectContaining({ google_customer_id: "1112223333" }),
      ],
      expect.anything(),
    );
  });

  it.each([
    { global: true, explicita: false },
    { global: false, explicita: true },
  ])("preserva regras pausadas sem resolver o ID global (%j)", async (ativa) => {
    existentes.push({ ...existentes[0], id: "explicita", google_customer_id: "1234567890" });
    expect(
      await salvarRegrasDeConversaoGoogle([
        { ...regra, enabled: ativa.global },
        {
          ...regra,
          enabled: ativa.explicita,
          google_customer_id: "1234567890",
          google_action_id: "77",
        },
      ]),
    ).toEqual({ ok: true });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({ google_customer_id: null, enabled: ativa.global }),
        expect.objectContaining({ google_customer_id: "1234567890", enabled: ativa.explicita }),
      ],
      expect.anything(),
    );
    // Só a regra LIGADA com destino explícito precisa da autorização de envio.
    expect(consultas.filter((c) => c.tabela === "ad_platform_connections")).toHaveLength(
      ativa.explicita ? 1 : 0,
    );
  });
});

describe("a conta de destino é conferida contra a autorização de ENVIO (#5359)", () => {
  it("grava a conta da própria autorização de envio", async () => {
    expect(
      await salvarRegrasDeConversaoGoogle([{ ...regra, google_customer_id: "1234567890" }]),
    ).toEqual({ ok: true });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ google_customer_id: "1234567890" })],
      expect.anything(),
    );
  });

  it("grava a conta filha alcançada pelo MCC da autorização de envio", async () => {
    conexao = { google_customer_id: "123-456-7890", google_login_customer_id: "999-999-9999" };
    expect(
      await salvarRegrasDeConversaoGoogle([
        {
          ...regra,
          google_customer_id: "1112223333",
          google_login_customer_id: "9999999999",
        },
      ]),
    ).toEqual({ ok: true });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ google_customer_id: "1112223333" })],
      expect.anything(),
    );
  });

  it("avisa sobre a conta de outra autorização, nomeando a conta, e grava", async () => {
    // 1112223333 sem MCC, conexão 1234567890 sem MCC: pode ser a conta de
    // relatórios do #5359, pode ser acesso direto do usuário OAuth. Só o Google
    // sabe; a gravação passa e a tela avisa para conferir.
    const resultado = await salvarRegrasDeConversaoGoogle([
      { ...regra, google_customer_id: "1112223333" },
    ]);
    // A tela não traduz texto pronto: recebe os VALORES e monta a frase
    // literal em pt/es, com o número da conta entrando por interpolação.
    expect(resultado).toEqual({
      ok: true,
      avisos: [{ conta: "1112223333", envio: "1234567890", mcc: null }],
    });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ google_customer_id: "1112223333" })],
      expect.anything(),
    );
    expect(consultas.map((c) => c.tabela)).not.toContain("google_ads_reporting_accounts");
  });

  it("avisa sobre a conta filha sem o MCC da autorização, e grava", async () => {
    conexao = { google_customer_id: "123-456-7890", google_login_customer_id: "999-999-9999" };
    expect(
      await salvarRegrasDeConversaoGoogle([{ ...regra, google_customer_id: "1112223333" }]),
    ).toEqual({
      ok: true,
      avisos: [{ conta: "1112223333", envio: "1234567890", mcc: "9999999999" }],
    });
    expect(mocks.upsert).toHaveBeenCalled();
  });

  it("recusa conta explícita quando não há autorização de envio conectada, e não grava", async () => {
    // Sem conexão de envio não há token que chegue a conta nenhuma: não é
    // "não confirmada", é sem destino. A lista inteira volta, sem escrita.
    conexao = null;
    expect(
      await salvarRegrasDeConversaoGoogle([{ ...regra, google_customer_id: "1112223333" }]),
    ).toEqual({ ok: false, error: "sem_autorizacao_de_envio" });
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("com token e sem conta padrão na conexão, a conta explícita grava e avisa", async () => {
    // O callback do OAuth grava o token antes de a conta padrão ser escolhida.
    // Nesse estado o envio funciona para a conta que a regra nomeia: não é
    // falta de autorização, e a lista não pode deixar de gravar.
    conexao = { google_customer_id: null, google_login_customer_id: null };
    expect(
      await salvarRegrasDeConversaoGoogle([{ ...regra, google_customer_id: "1112223333" }]),
    ).toEqual({
      ok: true,
      avisos: [{ conta: "1112223333", envio: null, mcc: null }],
    });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ google_customer_id: "1112223333" })],
      expect.anything(),
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          destinos_nao_confirmados: [{ customer_id: "1112223333", login_customer_id: null }],
        }),
      }),
    );
  });

  it("sem autorização de envio, a regra global e a pausada seguem gravando", async () => {
    conexao = null;
    expect(
      await salvarRegrasDeConversaoGoogle([
        regra,
        { ...regra, enabled: false, google_customer_id: "1112223333" },
      ]),
    ).toEqual({ ok: true });
    expect(mocks.upsert).toHaveBeenCalled();
  });

  it("o audit da gravação registra cada destino não confirmado, com o MCC da regra", async () => {
    conexao = { google_customer_id: "123-456-7890", google_login_customer_id: "999-999-9999" };
    await salvarRegrasDeConversaoGoogle([
      { ...regra, google_customer_id: "1234567890" },
      { ...regra, google_customer_id: "1112223333", google_action_id: "77" },
      {
        ...regra,
        google_customer_id: "4445556666",
        google_login_customer_id: "8888888888",
        google_action_id: "78",
      },
      {
        ...regra,
        google_customer_id: "7778889999",
        google_login_customer_id: "9999999999",
        google_action_id: "79",
      },
    ]);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          destinos_nao_confirmados: [
            { customer_id: "1112223333", login_customer_id: null },
            { customer_id: "4445556666", login_customer_id: "8888888888" },
          ],
        }),
      }),
    );
  });

  it("sem destino não confirmado, o audit não ganha o campo", async () => {
    await salvarRegrasDeConversaoGoogle([{ ...regra, google_customer_id: "1234567890" }]);
    // Metadata exato: a regra global que saiu da lista conta como desligada.
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { ligadas: 1, desligadas: 1 } }),
    );
  });

  it("regra pausada não avisa", async () => {
    expect(
      await salvarRegrasDeConversaoGoogle([
        { ...regra, enabled: false, google_customer_id: "1112223333" },
      ]),
    ).toEqual({ ok: true });
  });
});
