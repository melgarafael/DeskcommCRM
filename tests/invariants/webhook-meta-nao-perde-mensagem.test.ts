/**
 * O webhook direto da Meta não responde 200 para o que não gravou.
 *
 * O 200 diz à Meta "guardei", e ela não manda de novo. A rota respondia 200 também
 * quando o banco recusava a gravação por um instante (`statement timeout`, falta de
 * recurso, espera de trava), sem arquivar o corpo: a mensagem do cliente sumia, e o
 * cron `webhook-replay` não a via, porque não havia linha para reler.
 *
 *   - falha TRANSITÓRIA → 503, e a reentrega da Meta grava a mensagem uma vez só;
 *   - falha PERMANENTE → 200 (reentregar não muda), com o corpo cru arquivado `error`;
 *   - número que a organização não administra → 200, sem arquivo, como sempre.
 *
 * A recusa é do Postgres: um gatilho levanta o SQLSTATE do caso na tabela em que a
 * ingestão grava. Rota, ingestão, funções e índices são os reais; só o transporte
 * (PostgREST) é o adaptador de `tests/support`. Leitura não tem gatilho que a recuse,
 * então ali a consulta falha no `pool`.
 */
import { createHmac } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { routingPgSupabase } from "../support/routing-pg-supabase";

const banco = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco.client }));
vi.mock("@/lib/channels/meta/app", () => ({
  appDaMeta: async () => ({ appSecret: "app-secret-de-teste", verifyToken: "verify-de-teste" }),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { POST } from "@/app/api/v1/webhooks/meta/[token]/route";

const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 5,
});

const ORG = "ffffffff-2222-4000-8000-000000000001";
const SESSAO = "ffffffff-2222-4000-8000-000000000002";
const TOKEN = "token-do-webhook-meta-de-teste";
const NUMERO = "100000000000001";
const WABA = "200000000000001";
const CLIENTE = "5511900000003";

/** Enquanto ligado, a consulta que contém `trecho` falha com `codigo` — ou volta nula e sem erro, se ele falta. */
let desvio: { trecho: string; codigo?: string } | null = null;
const LEITURA_DA_SESSAO = '"meta_phone_number_id"=';

const TABELAS = ["messages", "contacts", "conversations"] as const;
type Tabela = (typeof TABELAS)[number];

async function bancoSao() {
  desvio = null;
  for (const t of TABELAS) await pool.query(`drop trigger if exists teste_recusa on public.${t}`);
}

/** O banco passa a recusar a gravação em `tabela` com este SQLSTATE. */
async function recusar(tabela: Tabela, codigo: string, operacao = "insert", quando = "true") {
  await pool.query(`create or replace function public.teste_recusa() returns trigger language plpgsql as $$
    begin raise exception 'recusa do teste' using errcode = '${codigo}'; end $$`);
  await pool.query(
    `create trigger teste_recusa before ${operacao} on public.${tabela} for each row when (${quando}) execute function public.teste_recusa()`,
  );
}

const agora = () => String(Math.floor(Date.now() / 1000));
const texto = (id: string) => ({ from: CLIENTE, id, timestamp: agora(), type: "text", text: { body: "oi, vocês entregam?" } });
const reacao = (id: string, alvo: string) => ({
  from: CLIENTE, id, timestamp: agora(), type: "reaction", reaction: { message_id: alvo, emoji: "👍" },
});

/** Entrega assinada, como a Meta manda. O mesmo `corpo` duas vezes é a reentrega. */
async function entregar(corpo: string) {
  const assinatura = createHmac("sha256", "app-secret-de-teste").update(corpo, "utf8").digest("hex");
  const res = await POST(
    new Request(`http://x/api/v1/webhooks/meta/${TOKEN}`, {
      method: "POST",
      body: corpo,
      headers: { "x-hub-signature-256": `sha256=${assinatura}` },
    }) as never,
    { params: Promise.resolve({ token: TOKEN }) },
  );
  return { status: res.status, corpo: (await res.json()) as { outcomes?: string[] } };
}

function envelope(field: string, conteudo: Record<string, unknown>, numero = NUMERO) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      id: WABA,
      changes: [{
        field,
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "5511300000000", phone_number_id: numero },
          ...conteudo,
        },
      }],
    }],
  });
}
const mensagens = (...lista: unknown[]) =>
  envelope("messages", { contacts: [{ profile: { name: "Cliente" }, wa_id: CLIENTE }], messages: lista });

const gravadas = async () =>
  (await pool.query("select external_id from messages where organization_id=$1 order by external_id", [ORG])).rows.map(
    (r: { external_id: string }) => r.external_id,
  );
/**
 * O arquivo de ERRO, que é o que este arquivo mede. A entrega com mensagem
 * recebida também nasce arquivada como `received` antes de processar (#6301), e
 * a que terminou fecha `processed`: essa linha é a rede da retomada, conferida
 * em `webhook-meta-retoma-entrada-interrompida.test.ts`.
 */
const arquivadas = async () =>
  (
    await pool.query(
      "select status, error_message, raw_body, valid_signature, provider from webhook_events_log where organization_id=$1 and status = 'error'",
      [ORG],
    )
  ).rows;

beforeAll(async () => {
  const client = {
    query: async (sql: string, valores?: unknown[]) => {
      if (!desvio || !sql.includes(desvio.trecho)) return pool.query(sql, valores);
      if (desvio.codigo) throw Object.assign(new Error("recusa do teste"), { code: desvio.codigo });
      return { rows: [{ r: null }] };
    },
  };
  banco.client = routingPgSupabase(client as unknown as Pool).client;
  await pool.query(
    "insert into organizations (id, slug, legal_name, display_name) values ($1, 'webhook-meta', 'Org', 'Org')",
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, webhook_path_token, webhook_secret_encrypted, status,
                                   provider, meta_phone_number_id, meta_waba_id)
     values ($1, $2, $3, '\\xab', 'WORKING', 'meta_cloud', $4, $5)`,
    [SESSAO, ORG, TOKEN, NUMERO, WABA],
  );
});

beforeEach(async () => {
  await bancoSao();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await pool.query("delete from webhook_events_log where organization_id=$1", [ORG]);
  await pool.query("delete from messages where organization_id=$1", [ORG]);
  await pool.query("delete from conversations where organization_id=$1", [ORG]);
  await pool.query("delete from contacts where organization_id=$1", [ORG]);
});

afterAll(async () => {
  await pool.end();
});

describe("mensagem do cliente", () => {
  it("controle: com o banco são ela entra, e a entrega repetida não duplica nem arquiva", async () => {
    const corpo = mensagens(texto("wamid.A"));
    expect(await entregar(corpo)).toEqual({ status: 200, corpo: { received: 1, outcomes: ["ingested"] } });
    expect((await entregar(corpo)).corpo.outcomes).toEqual(["duplicate"]);
    expect(await gravadas()).toEqual(["wamid.A"]);
    expect(await arquivadas()).toEqual([]);
    // A linha da entrega aceita (#6301): fechada pela que terminou, e a reentrega
    // cai na mesma (id derivado do corpo).
    const aceitas = await pool.query("select status from webhook_events_log where organization_id=$1", [ORG]);
    expect(aceitas.rows).toEqual([{ status: "processed" }]);
  });

  it.each([
    ["messages", "57014"],
    ["messages", "53200"],
    ["contacts", "57014"],
    ["conversations", "55P03"],
  ] as const)("%s recusa por %s: 503, e a reentrega grava a mensagem uma vez", async (tabela, codigo) => {
    const corpo = mensagens(texto("wamid.A"));
    await recusar(tabela, codigo);
    expect((await entregar(corpo)).status).toBe(503);
    expect(await gravadas()).toEqual([]);

    await bancoSao();
    expect((await entregar(corpo)).corpo.outcomes).toEqual(["ingested"]);
    expect(await gravadas()).toEqual(["wamid.A"]);
  });

  it.each([
    ["57014", 503],
    ["PGRST116", 200],
  ] as const)("a leitura da sessão falha com %s: %i", async (codigo, esperado) => {
    desvio = { trecho: LEITURA_DA_SESSAO, codigo };
    expect((await entregar(mensagens(texto("wamid.A")))).status).toBe(esperado);
    expect(await arquivadas()).toHaveLength(esperado === 200 ? 1 : 0);
  });

  it.each([
    ["fn_upsert_wa_contact", "contato: sem resposta"],
    ["fn_upsert_wa_conversation", "conversa: sem resposta"],
  ])("%s volta sem id e sem erro (corrida perdida): 503, e o log diz a etapa", async (trecho, reason) => {
    desvio = { trecho };
    expect((await entregar(mensagens(texto("wamid.A")))).status).toBe(503);
    expect(console.error).toHaveBeenCalledWith(
      "[meta.ingest] inbound não ingerido",
      expect.objectContaining({ status: "failed", reason, external_id: "wamid.A" }),
    );
  });

  it.each([["messages", "mensagem"], ["contacts", "contato"], ["conversations", "conversa"]] as const)(
    "%s recusa por falha permanente: 200, e o corpo cru fica no arquivo com o motivo",
    async (tabela, etapa) => {
      const corpo = mensagens(texto("wamid.A"));
      await recusar(tabela, "P0001");
      expect(await entregar(corpo)).toEqual({ status: 200, corpo: { received: 1, outcomes: ["failed"] } });
      expect(await arquivadas()).toEqual([
        {
          status: "error",
          error_message: `ingestao: mensagem: ${etapa}: recusa do teste`,
          raw_body: corpo,
          valid_signature: true,
          provider: "meta_cloud",
        },
      ]);
    },
  );

  it("lote: a que falhou não segura as outras, e a reentrega completa sem duplicar", async () => {
    const corpo = mensagens(texto("wamid.A"), texto("wamid.B"), texto("wamid.C"));
    await recusar("messages", "57014", "insert", "new.external_id = 'wamid.B'");
    expect((await entregar(corpo)).status).toBe(503);
    expect(await gravadas()).toEqual(["wamid.A", "wamid.C"]);

    await bancoSao();
    expect((await entregar(corpo)).corpo.outcomes).toEqual(["duplicate", "ingested", "duplicate"]);
    expect(await gravadas()).toEqual(["wamid.A", "wamid.B", "wamid.C"]);
  });

  it("lote com as duas falhas: a transitória manda, e o arquivo só nasce quando não há mais o que esperar", async () => {
    const corpo = mensagens(texto("wamid.A"), texto("wamid.B"), texto("wamid.C"));
    await recusar("messages", "P0001", "insert", "new.external_id <> 'wamid.C'");
    await pool.query(`create or replace function public.teste_recusa() returns trigger language plpgsql as $$
      begin raise exception 'recusa do teste' using errcode = case new.external_id when 'wamid.B' then '57014' else 'P0001' end; end $$`);
    expect((await entregar(corpo)).status).toBe(503);
    expect(await arquivadas()).toEqual([]);

    await bancoSao();
    await recusar("messages", "P0001", "insert", "new.external_id <> 'wamid.C'");
    expect((await entregar(corpo)).corpo.outcomes).toEqual(["failed", "failed", "duplicate"]);
    expect(await arquivadas()).toEqual([
      expect.objectContaining({
        error_message: "ingestao: mensagem: mensagem: recusa do teste; mensagem: mensagem: recusa do teste",
      }),
    ]);
  });

  it("lote com status de entrega: a reentrega não duplica mensagem nem repete o `message.failed`", async () => {
    await entregar(mensagens(texto("wamid.ANTES")));
    await pool.query(
      `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, external_id, sent_at)
       select organization_id, conversation_id, channel_session_id, contact_id, 'text', 'outbound', 'sent', 'user', 'wamid.SAIDA', now()
         from messages where organization_id=$1 and external_id='wamid.ANTES'`,
      [ORG],
    );
    const avisosDeFalha = async () =>
      (
        await pool.query(
          "select count(*)::int n from event_log where organization_id=$1 and event_type='message.failed'",
          [ORG],
        )
      ).rows[0].n;
    // Mensagens e status vêm em blocos (`changes`) separados da mesma entrega.
    const lote = JSON.parse(mensagens(texto("wamid.A"), texto("wamid.B")));
    const status = { id: "wamid.SAIDA", status: "failed", timestamp: agora(), recipient_id: CLIENTE, errors: [{ code: 131026, title: "Message undeliverable" }] };
    lote.entry[0].changes.push(JSON.parse(envelope("messages", { statuses: [status] })).entry[0].changes[0]);
    const corpo = JSON.stringify(lote);
    await recusar("messages", "57014", "insert", "new.external_id = 'wamid.B'");
    expect((await entregar(corpo)).status).toBe(503);
    expect(await gravadas()).toEqual(["wamid.A", "wamid.ANTES", "wamid.SAIDA"]);
    expect(await avisosDeFalha()).toBe(1);

    await bancoSao();
    expect((await entregar(corpo)).corpo.outcomes).toEqual(["duplicate", "ingested"]);
    expect(await gravadas()).toEqual(["wamid.A", "wamid.ANTES", "wamid.B", "wamid.SAIDA"]);
    expect(await avisosDeFalha()).toBe(1);
  });

  it("lote grande: o motivo arquivado é cortado em 500 caracteres", async () => {
    await recusar("messages", "P0001");
    await entregar(mensagens(...Array.from({ length: 20 }, (_, i) => texto(`wamid.${i}`))));
    expect((await arquivadas())[0].error_message).toHaveLength(500);
  });

  it("número que a organização não administra: 200, sem pedir reentrega nem arquivar", async () => {
    const r = await entregar(envelope("messages", { messages: [texto("wamid.A")] }, "999"));
    expect(r).toEqual({ status: 200, corpo: { received: 1, outcomes: ["no_session"] } });
    expect(await arquivadas()).toEqual([]);
  });
});

describe("os outros eventos da mesma rota", () => {
  const eco = envelope("smb_message_echoes", {
    message_echoes: [{ from: "5511300000000", to: CLIENTE, id: "wamid.ECO", timestamp: agora(), type: "text", text: { body: "já te atendo" } }],
  });
  const agenda = envelope("smb_app_state_sync", {
    state_sync: [{ type: "contact", contact: { full_name: "Cliente da Loja", phone_number: CLIENTE }, action: "add", metadata: { timestamp: agora() } }],
  });

  it.each([
    ["eco: mensagem", eco, "messages", "insert", "eco:ingested"],
    ["eco: contato", eco, "contacts", "insert", "eco:ingested"],
    ["eco: conversa", eco, "conversations", "insert", "eco:ingested"],
    ["contato: contato", agenda, "contacts", "insert", "contato:synced"],
    ["contato: nome_da_agenda", agenda, "contacts", "update of address_book_name", "contato:synced"],
  ] as const)("%s: transitória pede reentrega, permanente arquiva", async (motivo, corpo, tabela, operacao, sucesso) => {
    await recusar(tabela, "57014", operacao);
    expect((await entregar(corpo)).status).toBe(503);
    expect(await arquivadas()).toEqual([]);

    await bancoSao();
    await recusar(tabela, "P0001", operacao);
    expect((await entregar(corpo)).status).toBe(200);
    expect(await arquivadas()).toEqual([
      expect.objectContaining({ error_message: `ingestao: ${motivo}: recusa do teste` }),
    ]);

    await bancoSao();
    expect((await entregar(corpo)).corpo.outcomes).toEqual([sucesso]);
  });

  it("agenda: a pergunta do titular apagado falha: nada é gravado, e vale a mesma regra", async () => {
    desvio = { trecho: "titular", codigo: "57014" };
    expect((await entregar(agenda)).status).toBe(503);
    desvio = { trecho: "titular", codigo: "P0001" };
    expect((await entregar(agenda)).status).toBe(200);
    expect(await arquivadas()).toEqual([
      expect.objectContaining({ error_message: "ingestao: contato: titular_apagado: recusa do teste" }),
    ]);
    expect((await pool.query("select 1 from contacts where organization_id=$1", [ORG])).rowCount).toBe(0);
  });

  it("reação: transitória pede reentrega, permanente arquiva", async () => {
    await entregar(mensagens(texto("wamid.A")));
    const corpo = mensagens(reacao("wamid.R", "wamid.A"));
    await recusar("messages", "57014");
    expect((await entregar(corpo)).status).toBe(503);
    await bancoSao();
    await recusar("messages", "P0001");
    expect((await entregar(corpo)).status).toBe(200);
    expect(await arquivadas()).toEqual([
      expect.objectContaining({ error_message: expect.stringMatching(/^ingestao: reacao: /) }),
    ]);
    await bancoSao();
    expect((await entregar(corpo)).corpo.outcomes).toEqual(["reacao:ingested"]);
  });
});
