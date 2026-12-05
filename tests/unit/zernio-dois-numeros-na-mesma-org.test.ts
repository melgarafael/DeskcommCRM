/**
 * DOIS NÚMEROS ZERNIO NA MESMA ORGANIZAÇÃO — sem colisão.
 *
 * ─── O defeito, medido ──────────────────────────────────────────────────────
 *
 * O cadastro do canal intermediado resolvia "a conexão da organização" por
 * `organization_id` + `provider` com `.maybeSingle()`. Com dois números ativos,
 * o PostgREST devolve `PGRST116` (várias linhas) e o `error` era descartado:
 * `data` saía `null` e a organização aparecia como NÃO CONECTADA — enquanto os
 * dois números seguiam no banco. Pior: `garantirPerfil` devolvia sempre o MESMO
 * perfil da organização, e o provedor aceita um WhatsApp por perfil, de modo
 * que o segundo número voltava para a sessão do primeiro em vez de virar uma
 * conexão independente.
 *
 * ─── O que este arquivo prova ───────────────────────────────────────────────
 *
 *  1. a LEITURA da conexão não assume uma linha por organização: com duas
 *     sessões ativas a organização continua conectada, e a busca por número
 *     acha cada uma — e só ela;
 *  2. a GRAVAÇÃO de um segundo número insere uma sessão nova em vez de
 *     sobrescrever a primeira;
 *  3. o PERFIL do provedor é alocado por conexão: perfil ocupado não é
 *     reaproveitado, e o novo nome continua terminando no id da organização;
 *  4. a chave de unicidade do banco é a CONTA do provedor, nunca o par
 *     (organização, provedor) — é o que permite dois números na mesma org.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as CanalParceiro from "@/lib/channels/connect";
import type * as LimitesDePlano from "@/lib/cobranca/limites";
import type * as ConexaoPelaInstalacao from "@/lib/channels/zernio/conexao-pela-instalacao";
import type * as Credenciais from "@/lib/channels/zernio/credentials";

const h = vi.hoisted(() => ({
  chave: vi.fn(),
  find: vi.fn(),
  list: vi.fn(),
  byAccount: vi.fn(),
  save: vi.fn(),
  segredoAtual: vi.fn(),
  registrar: vi.fn(),
  garantirPerfil: vi.fn(),
  garantirPerfilLivre: vi.fn(),
  whatsappDoPerfil: vi.fn(),
  urlDaPagina: vi.fn(),
  contaNoPerfil: vi.fn(),
  limite: vi.fn(),
  marca: vi.fn(),
}));

vi.mock("@/lib/channels/connect", () => ({
  PARTNER_CHANNEL_LABEL: "Zernio",
  findPartnerSession: h.find,
  listPartnerSessions: h.list,
  findPartnerSessionByAccount: h.byAccount,
  savePartnerSession: h.save,
  segredoAtualDoWebhook: h.segredoAtual,
  registrarNoWebhookDaInstalacao: h.registrar,
}));
vi.mock("@/lib/channels/zernio/credentials", async (original) => ({
  ...(await original<typeof Credenciais>()),
  chaveDaInstalacao: h.chave,
}));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: h.marca }));
vi.mock("@/lib/channels/zernio/conexao-pela-instalacao", async (original) => ({
  ...(await original<typeof ConexaoPelaInstalacao>()),
  garantirPerfil: h.garantirPerfil,
  garantirPerfilLivre: h.garantirPerfilLivre,
  whatsappDoPerfil: h.whatsappDoPerfil,
  urlDaPaginaDeConexao: h.urlDaPagina,
  contaConectadaNoPerfil: h.contaNoPerfil,
}));
vi.mock("@/lib/cobranca/limites", async (original) => ({
  ...(await original<typeof LimitesDePlano>()),
  lerLimiteDoPlano: h.limite,
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: async (_db: unknown, v: string) => `cifrado:${v}`,
}));

import {
  concluirConexaoUmClique,
  iniciarConexaoUmClique,
  type ContextoDaConexao,
} from "@/lib/channels/conexao-um-clique";
import { emitirEstadoDaVolta } from "@/lib/channels/estado-da-volta";

const ORG = "11111111-1111-4111-8111-111111111111";
const PERFIL_1 = "a".repeat(24);
const PERFIL_2 = "c".repeat(24);
const CONTA_1 = "b".repeat(24);
const CONTA_2 = "d".repeat(24);
const SEGREDO = "segredo-interno-de-teste-123";
const AGORA = new Date("2026-12-05T12:00:00Z");

const ctx: ContextoDaConexao = {
  organizationId: ORG,
  organizationNome: "Loja da Ana",
  userId: "22222222-2222-4222-8222-222222222222",
  idioma: "pt-BR",
  segredo: SEGREDO,
  agora: AGORA,
  publicBase: "https://crm.exemplo.com",
};
const opcoes = { coexistencia: true, marca: "Marca Exemplo", cor: "#206ce8" };

/** Uma linha de `channel_sessions` como o PostgREST a devolve. */
function linha(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "sessao-1",
    zernio_account_id: CONTA_1,
    phone_number: "+551****0000",
    display_name: "Comercial",
    status: "WORKING",
    status_reason: null,
    webhook_path_token: "token-1",
    zernio_token_encrypted: "\\xcifrado",
    zernio_credencial_da_instalacao: false,
    zernio_profile_id: null,
    zernio_webhook_id: "w-1",
    archived_at: null,
    ...over,
  };
}

/**
 * Cliente PostgREST de mentira com a semântica que importa: `maybeSingle()`
 * devolve `PGRST116` com `data: null` quando há mais de uma linha — foi
 * exatamente assim que a organização com dois números virou "não conectada".
 */
function clienteCom(linhas: Record<string, unknown>[]) {
  const consulta = {
    select: () => consulta,
    eq: () => consulta,
    order: () => consulta,
    maybeSingle: async () =>
      linhas.length > 1
        ? {
            data: null,
            error: {
              code: "PGRST116",
              message: "JSON object requested, multiple (or no) rows returned",
            },
          }
        : { data: linhas[0] ?? null, error: null },
    then: (ok: (r: unknown) => unknown, falha: (e: unknown) => unknown) =>
      Promise.resolve({ data: linhas, error: null }).then(ok, falha),
  };
  return { from: () => consulta } as never;
}

let emUso = 0;
const admin = {
  from: () => {
    const q = {
      select: () => q,
      eq: () => q,
      is: () => q,
      neq: () => Promise.resolve({ count: emUso, error: null }),
    };
    return q;
  },
} as never;

const sessao1 = {
  id: "sessao-1",
  accountId: CONTA_1,
  phoneNumber: "+551****0000",
  displayName: "Comercial",
  status: "WORKING",
  statusReason: null,
  webhookPathToken: "token-1",
  hasApiKey: true,
  archivedAt: null,
  pelaInstalacao: true,
  profileId: PERFIL_1,
  webhookId: "w-1",
};
beforeEach(() => {
  vi.clearAllMocks();
  emUso = 0;
  h.chave.mockResolvedValue("chave-da-instalacao");
  h.find.mockResolvedValue(sessao1);
  // A organização JÁ tem o Comercial; o Suporte é a conexão que está chegando.
  h.list.mockResolvedValue([sessao1]);
  h.byAccount.mockImplementation(
    async (_db: unknown, _org: string, conta: string) =>
      [sessao1].find((s) => s.accountId === conta) ?? null,
  );
  h.save.mockResolvedValue({ error: null, id: "sessao-nova" });
  h.segredoAtual.mockResolvedValue(null);
  h.registrar.mockResolvedValue("w-novo");
  h.garantirPerfil.mockResolvedValue(PERFIL_1);
  h.garantirPerfilLivre.mockResolvedValue(PERFIL_2);
  // O perfil da organização JÁ tem o número do Comercial: é isso que fazia o
  // "adicionar" concluir na sessão do primeiro número em vez de abrir cadastro.
  h.whatsappDoPerfil.mockImplementation(async (_chave: unknown, perfil: string) =>
    perfil === PERFIL_1 ? { accountId: CONTA_1, telefone: "+551****0000", nome: "Comercial" } : null,
  );
  h.urlDaPagina.mockResolvedValue("https://provedor.test/cadastro");
  h.contaNoPerfil.mockResolvedValue({
    accountId: CONTA_2,
    telefone: "+551****1111",
    nome: "Suporte",
  });
  h.limite.mockResolvedValue(null);
  h.marca.mockResolvedValue({ nome: "Marca Exemplo", origens: { nome: "banco", cor: "banco" } });
});

describe("leitura: a organização não some quando tem dois números", () => {
  it("duas sessões ativas → a organização continua conectada, e a busca por número acha cada uma", async () => {
    const real = await vi.importActual<typeof CanalParceiro>("@/lib/channels/connect");
    const db = clienteCom([
      linha(),
      linha({
        id: "sessao-2",
        zernio_account_id: CONTA_2,
        phone_number: "+551****1111",
        display_name: "Suporte",
        webhook_path_token: "token-2",
      }),
    ]);

    const principal = await real.findPartnerSession(db, ORG);
    expect(
      principal,
      "com dois números ativos a organização não pode aparecer como 'não conectada' (PGRST116 do maybeSingle)",
    ).not.toBeNull();
    expect(principal?.accountId).toBe(CONTA_1);

    const segunda = await real.findPartnerSessionByAccount(db, ORG, CONTA_2);
    expect(segunda?.id, "a busca por número tem de achar a SEGUNDA conexão").toBe("sessao-2");
    expect(await real.findPartnerSessionByAccount(db, ORG, "e".repeat(24))).toBeNull();
  });
});

describe("gravação: um segundo número nasce como conexão própria", () => {
  it("concluir o segundo número NÃO sobrescreve a sessão do primeiro", async () => {
    const estado = emitirEstadoDaVolta(
      { organizationId: ORG, userId: ctx.userId, profileId: PERFIL_2 },
      { segredo: SEGREDO, agora: AGORA },
    );
    await concluirConexaoUmClique(admin, ctx, {
      estado,
      accountId: CONTA_2,
      profileId: PERFIL_2,
    });

    const entrada = h.save.mock.calls[0]?.[1] as { existingId: string | null; accountId: string };
    expect(
      entrada?.existingId,
      "o segundo número reutilizou a linha do primeiro: a conexão do Comercial seria substituída pelo Suporte",
    ).toBeNull();
    expect(entrada?.accountId).toBe(CONTA_2);
  });
});

describe("provedor: perfil é por conexão, não por organização", () => {
  it("perfil da organização já ocupado → o novo número pede um perfil NOVO, com o id da org no fim do nome", async () => {
    const chamadas: Array<{ metodo: string; caminho: string; corpo: unknown }> = [];
    const perfis: Array<{ _id: string; name: string }> = [
      { _id: PERFIL_1, name: `Marca Exemplo · Loja da Ana · ${ORG}` },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const caminho = url.replace("https://zernio.com/api/v1/", "");
        const corpo = init.body ? JSON.parse(init.body as string) : undefined;
        chamadas.push({ metodo: init.method ?? "GET", caminho, corpo });
        if (caminho === "profiles" && (init.method ?? "GET") === "GET") {
          return new Response(JSON.stringify({ profiles: perfis }), { status: 200 });
        }
        if (caminho === "profiles" && init.method === "POST") {
          const criado = { _id: PERFIL_2, name: (corpo as { name: string }).name };
          perfis.push(criado);
          return new Response(JSON.stringify({ profile: criado }), { status: 201 });
        }
        if (caminho.startsWith("accounts?profileId=")) {
          const perfil = decodeURIComponent(caminho.split("=")[1] ?? "");
          const contas =
            perfil === PERFIL_1
              ? [
                  {
                    _id: CONTA_1,
                    platform: "whatsapp",
                    username: "5511999990000",
                    displayName: "Comercial",
                    isActive: true,
                    profileId: PERFIL_1,
                  },
                ]
              : [];
          return new Response(JSON.stringify({ accounts: contas }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 500 });
      }),
    );

    const real = await vi.importActual<typeof ConexaoPelaInstalacao>(
      "@/lib/channels/zernio/conexao-pela-instalacao",
    );
    try {
      const escolhido = await real.garantirPerfilLivre("k", {
        id: ORG,
        nome: "Loja da Ana",
        marca: "Marca Exemplo",
      });
      expect(
        escolhido,
        "o perfil ocupado pelo primeiro número foi reaproveitado: o provedor recusa o segundo WhatsApp no mesmo perfil",
      ).toBe(PERFIL_2);

      const criacao = chamadas.find((c) => c.metodo === "POST" && c.caminho === "profiles");
      expect(criacao, "um perfil novo tem de ser criado no provedor").toBeDefined();
      const nome = (criacao?.corpo as { name: string }).name;
      expect(
        nome.endsWith(` · ${ORG}`),
        "o nome do perfil tem de terminar no id da organização",
      ).toBe(true);
      expect(nome).not.toBe(`Marca Exemplo · Loja da Ana · ${ORG}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("dois números na mesma org: o segundo vai para o cadastro em vez de concluir na sessão do primeiro", async () => {
    const inicio = await iniciarConexaoUmClique(admin, ctx, { ...opcoes, adicionar: true });
    expect(
      inicio.tipo,
      "o segundo número concluiu na sessão do primeiro em vez de abrir um cadastro novo",
    ).toBe("pagina");
    expect(h.garantirPerfil, "o perfil da organização (já ocupado) foi reaproveitado").not.toHaveBeenCalled();
  });
});

describe("chave de unicidade do banco", () => {
  it("a trava do canal intermediado é a CONTA do provedor, nunca o par (organização, provedor)", () => {
    const baseline = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8");
    const bloco = baseline.slice(
      baseline.indexOf("channel_sessions_zernio_account_id_ativo_unique"),
    );
    const definicao = bloco.slice(0, bloco.indexOf(";"));
    expect(
      definicao,
      "a unicidade do canal intermediado passou a ser por organização — dois números na mesma org colidiriam",
    ).toContain("(zernio_account_id)");
    expect(definicao).not.toContain("organization_id");
  });
});
