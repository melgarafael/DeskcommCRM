import { describe, expect, it } from "vitest";

import {
  autorizacaoDoEstadoDoEnvio,
  avisoDeConta,
  contaAlcancadaPelaAutorizacao,
  lerAutorizacaoDeConversao,
  listarContasDeConversao,
  regraSemAcessoConfirmado,
} from "@/lib/plataformas-de-anuncio/google/contas-de-conversao";

/** Cliente mínimo: só a leitura da conexão, encadeada como o supabase-js. */
function adminCom(linha: Record<string, unknown> | null, erro: { message: string } | null = null) {
  const chamadas: Array<{ tabela: string; filtros: Record<string, unknown>; naoNulo?: string }> =
    [];
  const admin = {
    from: (tabela: string) => {
      const chamada: { tabela: string; filtros: Record<string, unknown>; naoNulo?: string } = {
        tabela,
        filtros: {},
      };
      chamadas.push(chamada);
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => {
          chamada.filtros[k] = v;
          return q;
        },
        not: (k: string) => {
          chamada.naoNulo = k;
          return q;
        },
        maybeSingle: async () => ({ data: linha, error: erro }),
      };
      return q;
    },
  };
  return { admin, chamadas };
}

const CONEXAO = { google_customer_id: "123-456-7890", google_login_customer_id: null };

describe("autorização de envio de conversões é a fonte da lista", () => {
  it("lê a conexão NATIVA de conversões, com o refresh token exigido", async () => {
    const { admin, chamadas } = adminCom(CONEXAO);
    const leitura = await lerAutorizacaoDeConversao(admin as never, "org-A");
    expect(leitura).toEqual({
      ok: true,
      conectada: true,
      autorizacao: { customerId: "1234567890", loginCustomerId: null },
    });
    expect(chamadas).toEqual([
      {
        tabela: "ad_platform_connections",
        filtros: { organization_id: "org-A", platform: "google_ads" },
        naoNulo: "google_refresh_token_encrypted",
      },
    ]);
  });

  it("não lê as contas de relatório em nenhum caminho", async () => {
    const { admin, chamadas } = adminCom(CONEXAO);
    await listarContasDeConversao(admin as never, "org-A");
    expect(chamadas.map((c) => c.tabela)).toEqual(["ad_platform_connections"]);
  });

  it("a lista da tela é a conta que o envio alcança", async () => {
    const { admin } = adminCom({ ...CONEXAO, google_login_customer_id: "999-999-9999" });
    const lista = await listarContasDeConversao(admin as never, "org-A");
    expect(lista).toEqual({
      ok: true,
      contas: [{ customerId: "1234567890", label: "1234567890", loginCustomerId: "9999999999" }],
    });
    const leitura = await lerAutorizacaoDeConversao(admin as never, "org-A");
    if (!leitura.ok) throw new Error("leitura falhou");
    // Tudo o que a tela oferece passa na MESMA conferência que a gravação faz.
    for (const conta of lista.ok ? lista.contas : []) {
      expect(contaAlcancadaPelaAutorizacao(leitura.autorizacao, conta)).toBe(true);
    }
  });

  it("sem conexão utilizável a lista é vazia e nada é alcançável", async () => {
    expect(await listarContasDeConversao(adminCom(null).admin as never, "org-A")).toEqual({
      ok: true,
      contas: [],
    });
    const vazia = { customerId: null, loginCustomerId: null };
    expect(
      contaAlcancadaPelaAutorizacao(vazia, { customerId: "1112223333", loginCustomerId: null }),
    ).toBe(false);
  });

  it("conectada é a existência do token, não da conta padrão", async () => {
    expect(await lerAutorizacaoDeConversao(adminCom(null).admin as never, "org-A")).toEqual({
      ok: true,
      conectada: false,
      autorizacao: { customerId: null, loginCustomerId: null },
    });
    // O callback do OAuth grava o token antes da conta: conectada, sem conta padrão.
    const semConta = adminCom({ google_customer_id: null, google_login_customer_id: null });
    expect(await lerAutorizacaoDeConversao(semConta.admin as never, "org-A")).toEqual({
      ok: true,
      conectada: true,
      autorizacao: { customerId: null, loginCustomerId: null },
    });
  });

  it("falha de leitura não vira lista vazia silenciosa", async () => {
    const { admin } = adminCom(null, { message: "boom" });
    expect(await lerAutorizacaoDeConversao(admin as never, "org-A")).toEqual({
      ok: false,
      detalhe: "Não foi possível ler a autorização de envio de conversões.",
    });
    expect(await listarContasDeConversao(admin as never, "org-A")).toMatchObject({ ok: false });
  });
});

describe("o que a autorização de envio alcança", () => {
  const direta = { customerId: "1234567890", loginCustomerId: null };
  const comMcc = { customerId: "1234567890", loginCustomerId: "9999999999" };

  it("aceita a própria conta da conexão", () => {
    expect(
      contaAlcancadaPelaAutorizacao(direta, { customerId: "1234567890", loginCustomerId: null }),
    ).toBe(true);
    expect(
      contaAlcancadaPelaAutorizacao(comMcc, {
        customerId: "1234567890",
        loginCustomerId: "9999999999",
      }),
    ).toBe(true);
  });

  it("aceita a conta filha pelo MCC da conexão, e só por ele", () => {
    expect(
      contaAlcancadaPelaAutorizacao(comMcc, {
        customerId: "1112223333",
        loginCustomerId: "9999999999",
      }),
    ).toBe(true);
    expect(
      contaAlcancadaPelaAutorizacao(comMcc, { customerId: "1112223333", loginCustomerId: null }),
    ).toBe(false);
    expect(
      contaAlcancadaPelaAutorizacao(comMcc, {
        customerId: "1112223333",
        loginCustomerId: "8888888888",
      }),
    ).toBe(false);
  });

  it("não confirma a conta de outra autorização, mesmo com formato válido", () => {
    // 1112223333 sem MCC: pode ser acesso direto do usuário OAuth, pode ser a
    // conta de relatórios do #5359. A regra estática não decide — quem grava avisa.
    expect(
      contaAlcancadaPelaAutorizacao(direta, { customerId: "1112223333", loginCustomerId: null }),
    ).toBe(false);
  });

  it("o aviso leva a conta, a conta de envio e o MCC em valores", () => {
    expect(avisoDeConta("1112223333", direta)).toEqual({
      conta: "1112223333",
      envio: "1234567890",
      mcc: null,
    });
    expect(avisoDeConta("1112223333", comMcc)).toEqual({
      conta: "1112223333",
      envio: "1234567890",
      mcc: "9999999999",
    });
    expect(avisoDeConta("1112223333", { customerId: null, loginCustomerId: null })).toEqual({
      conta: "1112223333",
      envio: null,
      mcc: null,
    });
  });
});

describe("a marcação por regra usa a autorização de envio (#5359)", () => {
  const envioDireto = { customerId: "1234567890", loginCustomerId: null };
  const envioComMcc = { customerId: "1234567890", loginCustomerId: "9999999999" };

  it("normaliza o formato legado da coluna antes de comparar", () => {
    // A coluna aceita `123-456-7890`; a regra grava 10 dígitos. Sem normalizar,
    // a conta da própria conexão apareceria como "sem acesso".
    expect(
      autorizacaoDoEstadoDoEnvio({ customerId: "123-456-7890", loginCustomerId: null }),
    ).toEqual({ customerId: "1234567890", loginCustomerId: null });
    expect(
      regraSemAcessoConfirmado(
        autorizacaoDoEstadoDoEnvio({ customerId: "123-456-7890", loginCustomerId: null }),
        { googleCustomerId: "1234567890", googleLoginCustomerId: null },
      ),
    ).toBe(false);
    expect(autorizacaoDoEstadoDoEnvio({ customerId: "abc", loginCustomerId: "12" })).toEqual({
      customerId: null,
      loginCustomerId: null,
    });
  });

  it("não marca a conta da conexão nem a filha sob o MCC dela", () => {
    expect(
      regraSemAcessoConfirmado(envioDireto, {
        googleCustomerId: "1234567890",
        googleLoginCustomerId: null,
      }),
    ).toBe(false);
    expect(
      regraSemAcessoConfirmado(envioComMcc, {
        googleCustomerId: "1112223333",
        googleLoginCustomerId: "9999999999",
      }),
    ).toBe(false);
  });

  it("marca a conta de OUTRA autorização — o caso do #5359", () => {
    // Conta de relatórios (outro vínculo), com formato impecável de 10 dígitos.
    expect(
      regraSemAcessoConfirmado(envioDireto, {
        googleCustomerId: "1112223333",
        googleLoginCustomerId: null,
      }),
    ).toBe(true);
    expect(
      regraSemAcessoConfirmado(envioComMcc, {
        googleCustomerId: "1112223333",
        googleLoginCustomerId: "8888888888",
      }),
    ).toBe(true);
  });

  it("regra sem conta explícita não é marcada: ela usa a conta da conexão", () => {
    expect(regraSemAcessoConfirmado(envioDireto, {})).toBe(false);
    expect(regraSemAcessoConfirmado(envioDireto, { googleCustomerId: null })).toBe(false);
  });
});
