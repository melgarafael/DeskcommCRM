/**
 * O webhook do canal Datafy não responde 200 para o que não gravou.
 *
 * O 200 diz ao parceiro "guardei", e ele não manda de novo. O canal reusa a
 * MESMA `ingestMetaInbound` da rota direta da Meta, mas o desfecho `failed` só
 * entrava na lista de `outcomes`: o laço seguia e `datafyInbound` terminava
 * sempre em `ok: true`. A entrada então fechava o arquivo como `processed`, com
 * `error_message` nulo, e respondia 200 — a mensagem do cliente sumia e o
 * arquivo dizia que deu certo (issue #6119, mesma família da #6076/#6100).
 *
 * Agora a política é a da rota direta:
 *
 *   - falha TRANSITÓRIA → 503 com `Retry-After`, e a reentrega grava a mensagem
 *     uma vez só;
 *   - falha PERMANENTE → 200 (reentregar não muda), com o corpo cru arquivado
 *     `error` e o motivo em `error_message`;
 *   - o lote não muda de comportamento para os outros canais: o campo novo do
 *     desfecho só nasce quando uma gravação falha.
 *
 * A recusa é do Postgres: um gatilho levanta o SQLSTATE do caso na tabela em que
 * a ingestão grava. Rota, ingestão, funções e índices são os reais; só o
 * transporte (PostgREST) é o adaptador de `tests/support`, e a decifra do
 * segredo da sessão é dublada — o HMAC do parceiro, esse é real.
 */
import { createHmac } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { routingPgSupabase } from "../support/routing-pg-supabase";

const banco = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco.client }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
// O cron do replay é medido pelo efeito no banco, não pela autenticação nem pelo
// portão do piso ocioso: a autenticação tem prova própria e o portão também.
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/cron/piso-ocioso", () => ({ recursoOcioso: async () => false }));
// O segredo do painel do parceiro mora cifrado na sessão (`fn_encrypt_oauth`,
// GUC da instalação) e não é o que esta prova mede: aqui o texto claro é fixo e
// o HMAC conferido é o de verdade.
vi.mock("@/lib/webhooks/secrets", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  return { ...real, decryptWebhookSecret: async () => "whsec_segredo_do_painel_de_teste" };
});

import { POST } from "@/app/api/v1/webhooks/channel/[token]/route";
import { GET as cronWebhookReplay } from "@/app/api/v1/cron/webhook-replay/route";

const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 5,
});

const ORG = "ffffffff-3333-4000-8000-000000000001";
const SESSAO = "ffffffff-3333-4000-8000-000000000002";
const TOKEN = "token-do-webhook-datafy-de-teste";
const NUMERO = "100000000000003";
const WABA = "200000000000003";
const CLIENTE = "5511900000004";
const TS = "1700000000";
const SEGREDO = "whsec_segredo_do_painel_de_teste";

/** Enquanto ligado, a consulta que contém `trecho` falha com `codigo`. */
let desvio: { trecho: string; codigo?: string } | null = null;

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

function envelope(field: string, conteudo: Record<string, unknown>, numero = NUMERO) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      id: WABA,
      changes: [{
        field,
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "5531300000000", phone_number_id: numero },
          ...conteudo,
        },
      }],
    }],
  });
}
const mensagens = (...lista: unknown[]) =>
  envelope("messages", { contacts: [{ profile: { name: "Cliente" }, wa_id: CLIENTE }], messages: lista });
const eco = (id: string) =>
  envelope("smb_message_echoes", {
    message_echoes: [{ from: "5531300000000", to: CLIENTE, id, timestamp: agora(), type: "text", text: { body: "já te atendo" } }],
  });
const agenda = () =>
  envelope("smb_app_state_sync", {
    state_sync: [{ type: "contact", contact: { full_name: "Cliente da Loja", phone_number: CLIENTE }, action: "add", metadata: { timestamp: agora() } }],
  });

/** Entrega assinada como o parceiro assina: HMAC de `"{timestamp}.{corpo}"`. */
async function entregar(corpo: string) {
  const assinatura = createHmac("sha256", SEGREDO).update(`${TS}.${corpo}`, "utf8").digest("hex");
  const res = await POST(
    new Request(`http://x/api/v1/webhooks/channel/${TOKEN}`, {
      method: "POST",
      body: corpo,
      headers: { "x-datafy-signature-256": `sha256=${assinatura}`, "x-datafy-timestamp": TS },
    }) as never,
    { params: Promise.resolve({ token: TOKEN }) },
  );
  const json = (await res.json()) as {
    data?: { received: number; outcomes: string[] };
    error?: { code: string; message: string };
  };
  return { status: res.status, json, retryAfter: res.headers.get("retry-after") };
}

const gravadas = async () =>
  (await pool.query("select external_id from messages where organization_id=$1 order by external_id", [ORG])).rows.map(
    (r: { external_id: string }) => r.external_id,
  );
const arquivadas = async () =>
  (
    await pool.query(
      "select status, error_message, valid_signature, provider, raw_body from webhook_events_log where organization_id=$1 order by received_at, status",
      [ORG],
    )
  ).rows;

/** O cron lê o relógio da parede; recuar `received_at` põe a linha além da espera do replay. */
async function envelhecerArquivo(ms = 5 * 60 * 1000) {
  await pool.query(
    "update webhook_events_log set received_at = now() - ($1::int * interval '1 millisecond') where organization_id=$2",
    [ms, ORG],
  );
}

type RespostaDoCron = {
  data?: {
    transitorias_do_parceiro?: {
      lidas: number;
      processadas: number;
      ainda_falhando: number;
      desistidas: number;
    };
  };
};

async function chamarReplay() {
  const res = await cronWebhookReplay(new Request("http://x/api/v1/cron/webhook-replay") as never);
  return { status: res.status, json: (await res.json()) as RespostaDoCron };
}

beforeAll(async () => {
  process.env.DATAFY_ENABLED = "true";
  const client = {
    query: async (sql: string, valores?: unknown[]) => {
      if (!desvio || !sql.includes(desvio.trecho)) return pool.query(sql, valores);
      if (desvio.codigo) throw Object.assign(new Error("recusa do teste"), { code: desvio.codigo });
      return { rows: [{ r: null }] };
    },
  };
  banco.client = routingPgSupabase(client as unknown as Pool).client;
  await pool.query(
    "insert into organizations (id, slug, legal_name, display_name) values ($1, 'webhook-datafy', 'Org', 'Org')",
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_path_token, webhook_secret_encrypted,
                                   status, provider, datafy_phone_number_id, datafy_waba_id)
     values ($1, $2, 'datafy-teste', $3, '\\xab', 'WORKING', 'datafy', $4, $5)`,
    [SESSAO, ORG, TOKEN, NUMERO, WABA],
  );
});

beforeEach(async () => {
  await bancoSao();
  await pool.query("delete from webhook_events_log where organization_id=$1", [ORG]);
  await pool.query("delete from messages where organization_id=$1", [ORG]);
  await pool.query("delete from conversations where organization_id=$1", [ORG]);
  await pool.query("delete from contacts where organization_id=$1", [ORG]);
});

afterAll(async () => {
  delete process.env.DATAFY_ENABLED;
  await pool.end();
});

describe("mensagem do cliente", () => {
  it("controle: com o banco são ela entra, e a entrega repetida não duplica nem arquiva erro", async () => {
    const corpo = mensagens(texto("wamid.D1"));
    const primeira = await entregar(corpo);
    expect(primeira.status).toBe(200);
    expect(primeira.json.data).toEqual({ received: 1, outcomes: ["ingested"] });
    expect((await entregar(corpo)).json.data?.outcomes).toEqual(["duplicate"]);
    expect(await gravadas()).toEqual(["wamid.D1"]);
    // Cada entrega abre a SUA linha no arquivo; a repetida é `duplicate` e
    // também fecha `processed`, sem motivo — nada falhou.
    expect(await arquivadas()).toHaveLength(2);
    for (const linha of await arquivadas()) {
      expect(linha).toMatchObject({ status: "processed", error_message: null, valid_signature: true, provider: "datafy" });
    }
  });

  it.each(["55P03", "57014"])(
    "recusa transitória (%s): 503 com Retry-After, arquivo `error`, e a reentrega grava uma vez",
    async (codigo) => {
      const corpo = mensagens(texto("wamid.D1"));
      await recusar("messages", codigo);

      const r = await entregar(corpo);
      expect(r.status).toBe(503);
      expect(r.retryAfter).toBe("5");
      expect(r.json.error?.code).toBe("upstream_unavailable");
      expect(await gravadas()).toEqual([]);
      expect(await arquivadas()).toEqual([
        expect.objectContaining({
          status: "error",
          valid_signature: true,
          raw_body: corpo,
          error_message: expect.stringContaining("recusa do teste"),
        }),
      ]);

      await bancoSao();
      const reentrega = await entregar(corpo);
      expect(reentrega.status).toBe(200);
      expect(reentrega.json.data?.outcomes).toEqual(["ingested"]);
      expect(await gravadas()).toEqual(["wamid.D1"]);
      // A linha da tentativa que falhou continua `error`; a reentrega abre outra.
      expect((await arquivadas()).map((l: { status: string }) => l.status)).toEqual(["error", "processed"]);
    },
  );

  it("recusa permanente (P0001): 200 com o motivo no arquivo, em vez de `processed` sem motivo", async () => {
    const corpo = mensagens(texto("wamid.D1"));
    await recusar("messages", "P0001");

    const r = await entregar(corpo);
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({ received: 1, outcomes: ["failed"] });
    expect(await gravadas()).toEqual([]);
    expect(await arquivadas()).toEqual([
      expect.objectContaining({
        status: "error",
        valid_signature: true,
        error_message: "ingestao: mensagem: mensagem: recusa do teste",
      }),
    ]);
  });

  it("lote: a que falhou não segura as outras, e a reentrega completa sem duplicar", async () => {
    const corpo = mensagens(texto("wamid.D1"), texto("wamid.D2"), texto("wamid.D3"));
    await recusar("messages", "57014", "insert", "new.external_id = 'wamid.D2'");
    expect((await entregar(corpo)).status).toBe(503);
    expect(await gravadas()).toEqual(["wamid.D1", "wamid.D3"]);

    await bancoSao();
    const reentrega = await entregar(corpo);
    expect(reentrega.status).toBe(200);
    expect(reentrega.json.data?.outcomes).toEqual(["duplicate", "ingested", "duplicate"]);
    expect(await gravadas()).toEqual(["wamid.D1", "wamid.D2", "wamid.D3"]);
  });
});

describe("os outros eventos do mesmo canal", () => {
  it.each([
    ["eco", eco("wamid.ECO"), "messages", "ingestao: eco: mensagem: recusa do teste", "eco:ingested"],
    ["contato", agenda(), "contacts", "ingestao: contato: contato: recusa do teste", "contato:synced"],
  ] as const)("%s: transitória pede reentrega, permanente arquiva com o motivo", async (_, corpo, tabela, motivo, sucesso) => {
    await recusar(tabela, "57014");
    expect((await entregar(corpo)).status).toBe(503);
    expect(await arquivadas()).toEqual([
      expect.objectContaining({ status: "error", error_message: expect.stringContaining("recusa do teste") }),
    ]);

    await bancoSao();
    await recusar(tabela, "P0001");
    expect((await entregar(corpo)).status).toBe(200);
    const linhas = await arquivadas();
    expect(linhas).toHaveLength(2);
    expect(linhas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "error", error_message: expect.stringContaining("recusa do teste") }),
        expect.objectContaining({ status: "error", error_message: motivo }),
      ]),
    );

    await bancoSao();
    expect((await entregar(corpo)).json.data?.outcomes).toEqual([sucesso]);
  });
});

describe("cron webhook-replay: a falha transitória do Datafy", () => {
  it("recolhe a linha `error` transitória, grava UMA vez e a reentrega segue `duplicate`", async () => {
    const corpo = mensagens(texto("wamid.R1"));
    await recusar("messages", "57014");

    const primeira = await entregar(corpo);
    expect(primeira.status).toBe(503);
    expect(primeira.retryAfter).toBe("5");
    expect(await gravadas()).toEqual([]);
    expect((await arquivadas()).map((l: { status: string }) => l.status)).toEqual(["error"]);

    await bancoSao();
    await envelhecerArquivo();

    const rodada = await chamarReplay();
    expect(rodada.status).toBe(200);
    // O defeito: a linha transitória do Datafy (503 + Retry-After) ficava só no
    // arquivo e a mensagem nunca entrava no CRM.
    expect(await gravadas()).toEqual(["wamid.R1"]);
    expect(rodada.json.data?.transitorias_do_parceiro).toMatchObject({ lidas: 1, processadas: 1 });
    expect(await arquivadas()).toEqual([
      expect.objectContaining({ status: "processed", error_message: null, provider: "datafy" }),
    ]);

    // Rodada seguinte: a linha já fechou, não há o que tomar nem mensagem nova.
    const segunda = await chamarReplay();
    expect(segunda.status).toBe(200);
    expect(segunda.json.data?.transitorias_do_parceiro).toMatchObject({ lidas: 0 });
    expect(await gravadas()).toEqual(["wamid.R1"]);

    // Reentrega do parceiro depois do conserto: o 23505 da unique continua dedup.
    const reentrega = await entregar(corpo);
    expect(reentrega.status).toBe(200);
    expect(reentrega.json.data?.outcomes).toEqual(["duplicate"]);
    expect(await gravadas()).toEqual(["wamid.R1"]);
  });

  it("controle: erro permanente do Datafy não é recolhido pelo replay", async () => {
    const corpo = mensagens(texto("wamid.P1"));
    await recusar("messages", "P0001");

    const permanente = await entregar(corpo);
    expect(permanente.status).toBe(200);
    expect(await gravadas()).toEqual([]);
    expect(await arquivadas()).toEqual([
      expect.objectContaining({
        status: "error",
        valid_signature: true,
        error_message: "ingestao: mensagem: mensagem: recusa do teste",
      }),
    ]);

    await bancoSao();
    await envelhecerArquivo();

    const rodada = await chamarReplay();
    expect(rodada.status).toBe(200);
    expect(rodada.json.data?.transitorias_do_parceiro?.lidas ?? 0).toBe(0);
    // Reentregar não muda nada: a linha permanente não é tentada de novo.
    expect(await gravadas()).toEqual([]);
    expect(await arquivadas()).toEqual([
      expect.objectContaining({
        status: "error",
        valid_signature: true,
        error_message: "ingestao: mensagem: mensagem: recusa do teste",
      }),
    ]);
  });
});
