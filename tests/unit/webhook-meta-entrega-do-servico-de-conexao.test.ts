/**
 * O webhook do canal oficial recebendo do SERVIÇO DE CONEXÃO.
 *
 * `lib/channels/servico-de-conexao/webhook.test.ts` prova a assinatura isolada. O que
 * só a rota prova é QUEM pode usá-la: o cabeçalho do serviço abre uma segunda porta
 * numa rota que até aqui só aceitava o App Secret da Meta, e ela só pode existir para
 * a sessão que nasceu do serviço.
 */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SEGREDO = "whsec_segredo-de-teste-000000000000";
const APP_SECRET = "app-secret-da-instalacao";
const SESSAO = { id: "sess-1", organizationId: "org-1", wabaId: "2434045433735175", phoneNumberId: "123456" };

const ingeridos: Array<{ externalId: string }> = [];
const ecos: Array<{ externalId: string }> = [];
const arquivados: string[] = [];
const avisos: Array<Record<string, unknown>> = [];
let origem: string | null;
let erroDoBanco: { message: string } | null;
let segredoDecifrado: string | null;
let filtros: Record<string, unknown>;

vi.mock("@/lib/channels/meta/session", () => ({
  metaSessionByWebhookToken: async () => SESSAO,
  metaSessaoDoStatus: vi.fn(),
  metaSessaoUnicaDoStatus: vi.fn(),
}));
vi.mock("@/lib/channels/meta/app", () => ({ appDaMeta: async () => ({ appSecret: APP_SECRET, verifyToken: "v" }) }));
vi.mock("@/lib/channels/meta/ingest", () => ({
  ingestMetaInbound: async (_a: unknown, e: { externalId: string }) => {
    ingeridos.push(e);
    return { status: "ingested", efeitos: "concluidos" };
  },
  ingestMetaEcho: async (_a: unknown, e: { externalId: string }) => {
    ecos.push(e);
    return { status: "ingested" };
  },
  ingestMetaReaction: vi.fn(),
  ingestMetaAppContactSync: vi.fn(),
}));
vi.mock("@/lib/channels/meta/recusa-do-webhook", () => ({
  MOTIVO_DO_CONTRATO_VIOLADO: "contrato_violado",
  arquivarEntregaAceita: async (_a: unknown, e: { rawBody: string }) => {
    arquivados.push(e.rawBody);
    return "arquivo-1";
  },
  arquivarEntregaDaMeta: vi.fn(),
  registrarRecusaDoWebhookMeta: vi.fn(async () => ({ logId: "l", arquivo: "novo", aviso: "aberto" })),
}));
vi.mock("@/lib/channels/arquivo-de-webhook", () => ({ fecharArquivoDoWebhook: vi.fn() }));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: async () => segredoDecifrado,
  encryptWebhookSecret: async () => "cifrado",
}));
vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    warn: (_m: string, dados: Record<string, unknown>) => avisos.push(dados),
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      expect(tabela).toBe("channel_sessions");
      const no = {
        select: () => no,
        eq: (coluna: string, valor: unknown) => {
          filtros[coluna] = valor;
          return no;
        },
        maybeSingle: async () => ({
          data: erroDoBanco ? null : { meta_connection_origin: origem, webhook_secret_encrypted: "\\xCIFRADO" },
          error: erroDoBanco,
        }),
      };
      return no;
    },
  }),
}));

import { POST } from "@/app/api/v1/webhooks/meta/[token]/route";

const ctx = { params: Promise.resolve({ token: "token-de-teste" }) } as never;
const agora = () => Math.floor(Date.now() / 1000);

const embrulho = (event: string, value: object, waba = SESSAO.wabaId) =>
  JSON.stringify({ id: "e1", event, received_at: "2026-12-29T12:00:00Z", connection: { waba_id: waba }, value });
const MENSAGEM = {
  metadata: { phone_number_id: SESSAO.phoneNumberId },
  messages: [{ id: "wamid.1", from: "5511999999999", timestamp: "1798500000", type: "text", text: { body: "oi" } }],
};

function doServico(cru: string, opts: { segredo?: string; t?: number } = {}) {
  const t = opts.t ?? agora();
  const v1 = createHmac("sha256", opts.segredo ?? SEGREDO).update(`${t}.${cru}`).digest("hex");
  return { body: new Response(cru).body, headers: new Headers({ "x-ec-signature": `t=${t},v1=${v1}` }) } as never;
}

beforeEach(() => {
  ingeridos.length = 0;
  ecos.length = 0;
  arquivados.length = 0;
  avisos.length = 0;
  filtros = {};
  origem = "easycoexistence";
  erroDoBanco = null;
  segredoDecifrado = SEGREDO;
});

describe("sessão que nasceu do serviço de conexão", () => {
  it("entrega assinada: a mensagem é ingerida e arquivada no formato da Meta", async () => {
    const res = await POST(doServico(embrulho("messages", MENSAGEM)), ctx);
    expect(res.status).toBe(200);
    expect(ingeridos.map((e) => e.externalId)).toEqual(["wamid.1"]);
    // É do arquivo que o `webhook-replay` retoma: ele só sabe ler o envelope da Meta.
    expect(JSON.parse(arquivados[0]!)).toEqual({
      object: "whatsapp_business_account",
      entry: [{ id: SESSAO.wabaId, changes: [{ field: "messages", value: MENSAGEM }] }],
    });
    expect(filtros).toEqual({ organization_id: SESSAO.organizationId, id: SESSAO.id });
  });

  it("o que a empresa responde pelo celular entra como eco", async () => {
    const value = {
      metadata: { phone_number_id: SESSAO.phoneNumberId },
      message_echoes: [
        { id: "wamid.eco", from: "5511900000000", to: "5511999999999", timestamp: "1798500000", type: "text", text: { body: "já vai" } },
      ],
    };
    const res = await POST(doServico(embrulho("smb_message_echoes", value)), ctx);
    expect(res.status).toBe(200);
    expect(ecos.map((e) => e.externalId)).toEqual(["wamid.eco"]);
  });

  it("assinatura de outro segredo: 401 e nada entra", async () => {
    const res = await POST(doServico(embrulho("messages", MENSAGEM), { segredo: "whsec_de-outro-numero-00000" }), ctx);
    expect(res.status).toBe(401);
    expect(ingeridos).toEqual([]);
  });

  it("entrega velha: 401, e o log diz que foi o relógio", async () => {
    const res = await POST(doServico(embrulho("messages", MENSAGEM), { t: agora() - 3600 }), ctx);
    expect(res.status).toBe(401);
    expect(avisos[0]).toMatchObject({ motivo: "fora_do_prazo", channel_session_id: SESSAO.id });
  });

  it("evento de OUTRA conta da Meta é ignorado, mesmo bem assinado", async () => {
    const res = await POST(doServico(embrulho("messages", MENSAGEM, "999999999999")), ctx);
    expect(res.status).toBe(200);
    expect(ingeridos).toEqual([]);
  });

  it("banco fora: 503, para o serviço tentar de novo", async () => {
    erroDoBanco = { message: "timeout" };
    expect((await POST(doServico(embrulho("messages", MENSAGEM)), ctx)).status).toBe(503);
  });
});

describe("sessão conectada de outro jeito", () => {
  it.each(["token_manual", "embedded_signup", null])(
    "origem %s: a assinatura do serviço não vale, nem com o segredo certo",
    async (outra) => {
      origem = outra;
      const res = await POST(doServico(embrulho("messages", MENSAGEM)), ctx);
      expect(res.status).toBe(401);
      expect(ingeridos).toEqual([]);
      expect(avisos[0]).toMatchObject({ motivo: "outra_origem" });
    },
  );

  it("o cabeçalho do serviço não abre atalho: assinatura da Meta junto não o salva", async () => {
    origem = "token_manual";
    const cru = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const headers = new Headers({
      "x-ec-signature": "t=1,v1=00",
      "x-hub-signature-256": `sha256=${createHmac("sha256", APP_SECRET).update(cru).digest("hex")}`,
    });
    expect((await POST({ body: new Response(cru).body, headers } as never, ctx)).status).toBe(401);
  });

  it("a entrega da Meta segue como sempre", async () => {
    origem = "token_manual";
    const cru = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: SESSAO.wabaId, changes: [{ field: "messages", value: MENSAGEM }] }],
    });
    const headers = new Headers({
      "x-hub-signature-256": `sha256=${createHmac("sha256", APP_SECRET).update(cru).digest("hex")}`,
    });
    const res = await POST({ body: new Response(cru).body, headers } as never, ctx);
    expect(res.status).toBe(200);
    expect(ingeridos).toHaveLength(1);
  });
});
