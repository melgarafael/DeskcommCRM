import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * CONEXÃO DA CAIXA DE E-MAIL (#1121, fatia T1b).
 *
 * O que este arquivo tranca:
 *
 *   - o endereço é normalizado (trim + minúsculas) e validado antes de gravar;
 *   - o segredo do webhook só entra no formato `whsec_` (Resend/Svix);
 *   - sem a conta de e-mail da organização não há conexão;
 *   - caixa já ATIVA em outra sessão/empresa é recusada ANTES de gravar — o
 *     índice único chegaria tarde;
 *   - reconectar sobre sessão arquivada ressuscita a MESMA linha e gira token e
 *     segredo (nunca cria outra ao lado);
 *   - nada que sai destas funções carrega o segredo, em claro ou cifrado;
 *   - toda consulta da sessão leva `organization_id` à mão (client service role).
 */

const h = vi.hoisted(() => ({
  conta: null as { from_email: string; api_key_last4: string } | null,
  erroConta: null as Error | null,
  cifrado: true as boolean,
  reativarErro: null as { message: string } | null,
  reativacoes: [] as Array<{
    admin: unknown;
    target: Record<string, unknown>;
    patch: Record<string, unknown>;
    actor: Record<string, unknown>;
  }>,
}));

vi.mock("@/lib/email/resend-da-organizacao", () => ({
  estadoDaContaResend: vi.fn(async () => {
    if (h.erroConta) throw h.erroConta;
    return h.conta;
  }),
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: vi.fn(async (_admin: unknown, texto: string) => (h.cifrado ? `enc:${texto}` : null)),
}));
vi.mock("@/lib/channels/reactivate", () => ({
  reactivateChannelSession: vi.fn(async (admin: unknown, target: Record<string, unknown>, patch: Record<string, unknown>, actor: Record<string, unknown>) => {
    h.reativacoes.push({ admin, target, patch, actor });
    return { error: h.reativarErro, schemaOutdated: false, reactivated: Boolean(target.archivedAt) };
  }),
}));
vi.mock("@/lib/ai/elegibilidade/pre-go-live", () => ({
  metadataInicialDoCanal: () => ({ pre_go_live: true }),
}));

import { estadoDaContaResend } from "@/lib/email/resend-da-organizacao";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";
import {
  acharSessaoDoEmail,
  conectarEmail,
  desconectarEmail,
  enderecoAtivoEmOutraSessao,
  EMAIL_CHANNEL_PROVIDER,
  novoTokenDeCaminho,
  ROTULO_DO_CANAL,
} from "@/lib/channels/email/connect";

const CONTA = { from_email: "conta@empresa-teste.com", api_key_last4: "1234" };
const ORG = "org-email-conexao";
// Montado em pedaços: o literal inteiro tem forma de segredo real e o scanner
// do GitHub recusa o push. É falso.
const SEGREDO = "whsec_" + "a".repeat(24);

interface OpcaoFake {
  sessao?: Record<string, unknown> | null;
  emUso?: boolean;
  erroSessao?: string | null;
  erroUso?: string | null;
  erroInsert?: { message: string; code?: string } | null;
  erroUpdate?: string | null;
}

const inseridos: Record<string, unknown>[] = [];
const atualizados: Record<string, unknown>[] = [];
const operacoes: Array<{ operacao: string; filtros: Array<[string, unknown]> }> = [];

interface Construtor {
  select(colunas?: string): Construtor;
  eq(coluna: string, valor: unknown): Construtor;
  neq(coluna: string, valor: unknown): Construtor;
  is(coluna: string, valor: unknown): Construtor;
  order(coluna: string, opcoes?: unknown): Construtor;
  limit(n: number): Construtor;
  insert(payload: Record<string, unknown>): Construtor;
  update(payload: Record<string, unknown>): Construtor;
  maybeSingle(): Promise<{ data: unknown; error: unknown }>;
  then(
    onFulfilled: (valor: { data: unknown; error: unknown }) => unknown,
    onRejected?: (erro: unknown) => unknown,
  ): Promise<unknown>;
}

function adminFake(opcoes: OpcaoFake = {}) {
  const { sessao = null, emUso = false, erroSessao = null, erroUso = null, erroInsert = null, erroUpdate = null } = opcoes;
  return {
    from() {
      const filtros: Array<[string, unknown]> = [];
      let operacao = "select";
      let payload: Record<string, unknown> | null = null;
      const registro = {
        get operacao() {
          return operacao;
        },
        filtros,
      };
      operacoes.push(registro);

      const resultado = (): { data: unknown; error: unknown } => {
        if (operacao === "insert") {
          return erroInsert ? { data: null, error: erroInsert } : { data: { id: "sess-nova" }, error: null };
        }
        if (operacao === "update") {
          return erroUpdate ? { data: null, error: { message: erroUpdate } } : { data: null, error: null };
        }
        const perguntaPeloEndereco = filtros.some(([coluna]) => coluna === "email_address");
        if (perguntaPeloEndereco) {
          if (erroUso) return { data: null, error: { message: erroUso } };
          return { data: emUso ? [{ id: "sess-outra" }] : [], error: null };
        }
        if (erroSessao) return { data: null, error: { message: erroSessao } };
        return { data: sessao ? [sessao] : [], error: null };
      };

      const builder: Construtor = {
        select: () => builder,
        eq: (coluna, valor) => {
          filtros.push([coluna, valor]);
          return builder;
        },
        neq: (coluna, valor) => {
          filtros.push([`neq:${coluna}`, valor]);
          return builder;
        },
        is: (coluna, valor) => {
          filtros.push([coluna, valor]);
          return builder;
        },
        order: () => builder,
        limit: () => builder,
        insert: (novoPayload) => {
          operacao = "insert";
          payload = novoPayload;
          inseridos.push(novoPayload);
          return builder;
        },
        update: (novoPayload) => {
          operacao = "update";
          payload = novoPayload;
          atualizados.push(novoPayload);
          return builder;
        },
        maybeSingle: async () => resultado(),
        then: (onFulfilled, onRejected) => Promise.resolve(resultado()).then(onFulfilled, onRejected),
      };
      void payload;
      return builder;
    },
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.conta = CONTA;
  h.erroConta = null;
  h.cifrado = true;
  h.reativarErro = null;
  h.reativacoes.length = 0;
  inseridos.length = 0;
  atualizados.length = 0;
  operacoes.length = 0;
});

describe("conectarEmail · normalização e gravação", () => {
  it("normaliza o endereço (trim + minúsculas), cifra o segredo e gera token novo de 24 bytes", async () => {
    const r = await conectarEmail(adminFake(), {
      organizationId: ORG,
      endereco: "  Caixa@Empresa-Teste.COM  ",
      segredoDoWebhook: `  ${SEGREDO}  `,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("esperava conexão");
    expect(inseridos).toHaveLength(1);
    expect(inseridos[0]).toMatchObject({
      organization_id: ORG,
      provider: EMAIL_CHANNEL_PROVIDER,
      email_address: "caixa@empresa-teste.com",
      webhook_secret_encrypted: `enc:${SEGREDO}`,
      status: "WORKING",
      metadata: { pre_go_live: true, driver: "resend" },
    });
    const token = inseridos[0]!.webhook_path_token as string;
    expect(token).toMatch(/^[a-f0-9]{48}$/);
    expect(r.webhookPathToken).toBe(token);
    expect(encryptWebhookSecret).toHaveBeenCalledWith(expect.anything(), SEGREDO);
    expect(estadoDaContaResend).toHaveBeenCalledWith(expect.anything(), ORG);
    // As consultas da sessão levam a organização à mão (client service role).
    expect(operacoes[0]!.filtros).toContainEqual(["organization_id", ORG]);
  });

  it("não devolve o segredo — nem em claro, nem cifrado — em nenhuma saída", async () => {
    const r = await conectarEmail(adminFake(), {
      organizationId: ORG,
      endereco: "caixa@empresa-teste.com",
      segredoDoWebhook: SEGREDO,
      userId: "user-1",
      requestId: "req-1",
    });
    const texto = JSON.stringify(r);
    expect(texto).not.toContain(SEGREDO);
    expect(texto).not.toContain(`enc:${SEGREDO}`);
    expect(texto).not.toContain("webhook_secret");
    expect(texto).not.toContain('"segredo":');
  });

  it("recusa endereço fora do formato de e-mail antes de consultar a conta", async () => {
    const r = await conectarEmail(adminFake(), {
      organizationId: ORG,
      endereco: "caixa-sem-arroba",
      segredoDoWebhook: SEGREDO,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toMatchObject({ ok: false, reason: "email_address_invalid", status: 422 });
    expect(estadoDaContaResend).not.toHaveBeenCalled();
    expect(encryptWebhookSecret).not.toHaveBeenCalled();
    expect(inseridos).toHaveLength(0);
  });

  it("recusa segredo fora do formato whsec_ antes de consultar a conta", async () => {
    const r = await conectarEmail(adminFake(), {
      organizationId: ORG,
      endereco: "caixa@empresa-teste.com",
      segredoDoWebhook: "segredo-comum-do-painel",
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toMatchObject({ ok: false, reason: "email_webhook_secret_missing", status: 422 });
    expect(estadoDaContaResend).not.toHaveBeenCalled();
    expect(inseridos).toHaveLength(0);
  });

  it("sem conta de e-mail da organização, recusa email_account_missing e nada grava", async () => {
    h.conta = null;
    const r = await conectarEmail(adminFake(), {
      organizationId: ORG,
      endereco: "caixa@empresa-teste.com",
      segredoDoWebhook: SEGREDO,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toMatchObject({ ok: false, reason: "email_account_missing", status: 409 });
    expect(encryptWebhookSecret).not.toHaveBeenCalled();
    expect(inseridos).toHaveLength(0);
  });

  it("recusa caixa já ATIVA em outra sessão/empresa ANTES de cifrar e gravar", async () => {
    const admin = adminFake({ emUso: true });
    const r = await conectarEmail(admin, {
      organizationId: ORG,
      endereco: "caixa@empresa-teste.com",
      segredoDoWebhook: SEGREDO,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toMatchObject({ ok: false, reason: "email_address_in_use", status: 409 });
    expect(encryptWebhookSecret).not.toHaveBeenCalled();
    expect(inseridos).toHaveLength(0);
    const consultaEmUso = operacoes.find((o) => o.filtros.some(([c]) => c === "email_address"));
    expect(consultaEmUso).toBeDefined();
    // A pergunta alcança outra empresa de propósito; a de sessão da org leva
    // organization_id, esta não pode levar.
    expect(consultaEmUso!.filtros).not.toContainEqual(["organization_id", ORG]);
    expect(consultaEmUso!.filtros).toContainEqual(["archived_at", null]);
  });

  it("reconectar sobre sessão ARQUIVADA ressuscita a mesma linha e gira token e segredo", async () => {
    const admin = adminFake({
      sessao: {
        id: "sess-arquivada",
        email_address: "caixa@empresa-teste.com",
        display_name: "caixa@empresa-teste.com",
        status: "STOPPED",
        webhook_path_token: "token-antigo",
        webhook_secret_encrypted: "enc:segredo-antigo",
        archived_at: "2026-12-01T00:00:00Z",
      },
    });
    const r = await conectarEmail(admin, {
      organizationId: ORG,
      endereco: "Caixa@Empresa-Teste.com",
      segredoDoWebhook: SEGREDO,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("esperava conexão");
    expect(r.reactivated).toBe(true);
    expect(inseridos).toHaveLength(0);
    expect(h.reativacoes).toHaveLength(1);
    const { target, patch } = h.reativacoes[0]!;
    expect(target).toMatchObject({
      organizationId: ORG,
      channelSessionId: "sess-arquivada",
      archivedAt: "2026-12-01T00:00:00Z",
    });
    expect(patch.email_address).toBe("caixa@empresa-teste.com");
    expect(patch.webhook_path_token).toMatch(/^[a-f0-9]{48}$/);
    expect(patch.webhook_path_token).not.toBe("token-antigo");
    expect(patch.webhook_secret_encrypted).toBe(`enc:${SEGREDO}`);
    expect(patch.webhook_secret_encrypted).not.toBe("enc:segredo-antigo");
    expect(patch.metadata).toMatchObject({ driver: "resend" });
    expect(r.webhookPathToken).toBe(patch.webhook_path_token);
  });

  it("o token novo é aleatório a cada conexão", () => {
    expect(novoTokenDeCaminho()).not.toBe(novoTokenDeCaminho());
    expect(ROTULO_DO_CANAL).toBe("E-mail");
  });
});

describe("acharSessaoDoEmail e enderecoAtivoEmOutraSessao", () => {
  it("acharSessaoDoEmail consulta pela organização e pelo provider, ativa primeiro", async () => {
    const filtros: Array<[string, unknown]> = [];
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return builder;
      },
      order: () => builder,
      limit: () => builder,
      then: (ok: (v: unknown) => unknown) => ok({ data: [], error: null }),
    };
    const admin = { from: () => builder } as never;
    await acharSessaoDoEmail(admin, ORG);
    expect(filtros).toContainEqual(["organization_id", ORG]);
    expect(filtros).toContainEqual(["provider", EMAIL_CHANNEL_PROVIDER]);
  });

  it("acharSessaoDoEmail LANÇA em falha de consulta", async () => {
    await expect(acharSessaoDoEmail(adminFake({ erroSessao: "db fora" }), ORG)).rejects.toThrow(
      /email_session_lookup_failed/,
    );
  });

  it("enderecoAtivoEmOutraSessao LANÇA em falha de consulta", async () => {
    await expect(
      enderecoAtivoEmOutraSessao(adminFake({ erroUso: "db fora" }), "caixa@empresa-teste.com", null),
    ).rejects.toThrow(/email_address_lookup_failed/);
  });

  it("a resposta da consulta de sessão não traz o segredo cifrado", async () => {
    const admin = adminFake({
      sessao: {
        id: "sess-1",
        email_address: "caixa@empresa-teste.com",
        display_name: null,
        status: "WORKING",
        webhook_path_token: "token",
        webhook_secret_encrypted: "enc:segredo",
        archived_at: null,
      },
    });
    const sessao = await acharSessaoDoEmail(admin, ORG);
    expect(sessao).toMatchObject({ id: "sess-1", emailAddress: "caixa@empresa-teste.com", hasWebhookSecret: true });
    expect(JSON.stringify(sessao)).not.toContain("enc:segredo");
    expect(Object.keys(sessao!)).not.toContain("webhookSecretEncrypted");
  });
});

describe("desconectarEmail", () => {
  it("arquiva a sessão ativa com organization_id à mão e gira o token do caminho", async () => {
    const admin = adminFake({
      sessao: {
        id: "sess-1",
        email_address: "caixa@empresa-teste.com",
        display_name: null,
        status: "WORKING",
        webhook_path_token: "token-atual",
        webhook_secret_encrypted: "enc:segredo",
        archived_at: null,
      },
    });
    const r = await desconectarEmail(admin, ORG);
    expect(r).toMatchObject({ ok: true, channelSessionId: "sess-1", emailAddress: "caixa@empresa-teste.com" });
    const arquivamentos = atualizados.filter((u) => "archived_at" in u);
    expect(arquivamentos).toHaveLength(1);
    const arquivamento = arquivamentos[0]!;
    expect(arquivamento).toMatchObject({ status: "STOPPED" });
    expect(arquivamento.archived_at).toEqual(expect.any(String));
    expect(arquivamento.webhook_path_token).toMatch(/^[a-f0-9]{48}$/);
    expect(arquivamento.webhook_path_token).not.toBe("token-atual");
    const atualizacao = operacoes.find((o) => o.operacao === "update");
    expect(atualizacao?.filtros).toContainEqual(["organization_id", ORG]);
    expect(atualizacao?.filtros).toContainEqual(["id", "sess-1"]);
  });

  it("sem sessão ativa devolve email_not_connected (404) e não atualiza nada", async () => {
    const r = await desconectarEmail(adminFake({ sessao: null }), ORG);
    expect(r).toMatchObject({ ok: false, reason: "email_not_connected", status: 404 });
    expect(atualizados).toHaveLength(0);
  });
});
