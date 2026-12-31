/**
 * A entrega da Meta que cai depois de gravar a mensagem é retomada pelo arquivo,
 * sem repetir efeito (#6301).
 *
 * Antes: a rota gravava a mensagem e só depois rodava o carimbo, o opt-out, o
 * negócio e o despacho do agente. Se o processo morresse no meio, a reentrega
 * batia no `23505`, devolvia `duplicate`, e nada mais rodava: a mensagem ficava no
 * inbox sem resposta, sem janela de 24 h e, se era um "PARAR", sem bloquear o
 * contato.
 *
 * Agora a rota arquiva a entrega antes de processar e só a entrega que terminou
 * os efeitos fecha a linha. O `webhook-replay` retoma a linha aberta pela marca
 * dos efeitos (`efeitos_da_entrada`): sem marca roda tudo; marca sem fim roda só
 * o que é seguro repetir e avisa a Central.
 *
 * A queda é simulada assim: depois da escrita escolhida, nenhuma consulta da
 * primeira entrega volta (o processo morreu). Rota, ingestão, funções, gatilhos e
 * índices são os reais; só o transporte (PostgREST) é o adaptador de
 * `tests/support`.
 */
import { createHmac, randomUUID as randomUuid } from "node:crypto";

import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { routingPgSupabase } from "../support/routing-pg-supabase";

const banco = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco.client }));
vi.mock("@/lib/channels/meta/app", () => ({
  appDaMeta: async () => ({ appSecret: "app-secret-de-teste", verifyToken: "verify-de-teste" }),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { POST } from "@/app/api/v1/webhooks/meta/[token]/route";
import { podarMarcasDosEfeitos, reivindicarEfeitos } from "@/lib/channels/meta/efeitos-da-entrada";
import { retomarEntregasDaMeta } from "@/lib/channels/meta/retomar-entregas";
import { MAX_TENTATIVAS } from "@/lib/channels/reprocessar-arquivo-de-webhook";
import { lerEnvelopeMeta } from "@/lib/channels/meta/envelope";
import { ingestMetaInbound } from "@/lib/channels/meta/ingest";
import { parseMetaWebhook, type InboundMessageEvent } from "@/lib/channels/meta/webhook";
import {
  MENSAGEM_DO_NUMERO_OFICIAL_INTERROMPIDA,
  MENSAGEM_DO_NUMERO_OFICIAL_QUE_NAO_ENTROU,
  MENSAGEM_DO_NUMERO_OFICIAL_SEM_ATENDIMENTO,
} from "@/lib/event-log/aviso-de-evento-morto";

const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 5,
});

const ORG = "ffffffff-6301-4000-8000-000000000001";
const SESSAO = "ffffffff-6301-4000-8000-000000000002";
const TOKEN = "token-do-webhook-meta-retomada";
const NUMERO = "100000000006301";
const WABA = "200000000006301";
const CLIENTE = "5511900006301";

/** `depoisDe`: a próxima escrita que casar "derruba o processo" depois de gravar. */
const queda: { depoisDe: RegExp | null; caiu: boolean } = { depoisDe: null, caiu: false };
/** Enquanto ligado, a consulta que contém `trecho` falha com `codigo`. */
let desvio: { trecho: string | string[]; codigo: string } | null = null;
const INSERT_DA_MENSAGEM = /insert\s+into\s+("?public"?\.)?"?messages"?/i;
const INSERT_DA_MARCA = /insert\s+into\s+("?public"?\.)?"?efeitos_da_entrada"?/i;

const agora = () => String(Math.floor(Date.now() / 1000));
/** Um timestamp por mensagem: a Meta reentrega o MESMO corpo, e o id da entrega sai dele. */
const horaDe = new Map<string, string>();
const corpoDe = (id: string, body = "oi, vocês entregam?", timestamp = horaDe.get(id) ?? horaDe.set(id, agora()).get(id)!) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      id: WABA,
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "5511300000000", phone_number_id: NUMERO },
          contacts: [{ profile: { name: "Cliente" }, wa_id: CLIENTE }],
          messages: [{ from: CLIENTE, id, timestamp, type: "text", text: { body } }],
        },
      }],
    }],
  });

function entregar(corpo: string) {
  const assinatura = createHmac("sha256", "app-secret-de-teste").update(corpo, "utf8").digest("hex");
  return POST(
    new Request(`http://x/api/v1/webhooks/meta/${TOKEN}`, {
      method: "POST",
      body: corpo,
      headers: { "x-hub-signature-256": `sha256=${assinatura}` },
    }) as never,
    { params: Promise.resolve({ token: TOKEN }) },
  ).then(async (res) => ({ status: res.status, corpo: (await res.json()) as { outcomes?: string[] } }));
}

/** A primeira entrega morre depois da escrita `depoisDe`; devolve quando ela "caiu". */
async function entregarECair(corpo: string, depoisDe: RegExp) {
  queda.depoisDe = depoisDe;
  void entregar(corpo);
  await vi.waitFor(() => expect(queda.caiu).toBe(true), { timeout: 10_000 });
  queda.caiu = false; // outro processo atende o que vem depois
}

/** O cron roda cinco minutos depois: a linha do arquivo fica mais velha que a espera. */
async function rodarOReplay(idade = "6 minutes") {
  await pool.query(
    "update webhook_events_log set received_at = now() - $2::interval where organization_id = $1 and status = 'received'",
    [ORG, idade],
  );
  return retomarEntregasDaMeta(banco.client as never, new Date());
}

async function estado(externalId: string) {
  const msg = await pool.query("select id, conversation_id from messages where organization_id=$1 and external_id=$2", [
    ORG,
    externalId,
  ]);
  const id = msg.rows[0]?.id as string | undefined;
  const contar = async (sql: string) => Number((await pool.query(sql, [ORG, id])).rows[0].n);
  const despachos = id
    ? await contar(
        "select count(*)::int n from event_log where organization_id=$1 and entity_id=$2 and event_type='ai_agent.dispatch_requested'",
      )
    : 0;
  const marca = id
    ? ((await pool.query("select concluido_em from efeitos_da_entrada where organization_id=$1 and message_id=$2", [ORG, id]))
        .rows[0] ?? null)
    : null;
  const conversa = msg.rows[0]
    ? (await pool.query("select last_inbound_at from conversations where id=$1", [msg.rows[0].conversation_id])).rows[0]
    : null;
  return {
    linhas: msg.rowCount,
    despachos,
    carimbada: conversa?.last_inbound_at != null,
    marca: marca === null ? "nenhuma" : marca.concluido_em ? "concluida" : "iniciada",
  };
}

/** O `estado` sem a marca: para o caso em que a tabela dela foi tirada do lugar. */
async function estadoSemMarca(externalId: string) {
  const msg = await pool.query("select id, conversation_id from messages where organization_id=$1 and external_id=$2", [
    ORG,
    externalId,
  ]);
  const id = msg.rows[0]?.id as string | undefined;
  const despachos = id
    ? Number(
        (
          await pool.query(
            "select count(*)::int n from event_log where organization_id=$1 and entity_id=$2 and event_type='ai_agent.dispatch_requested'",
            [ORG, id],
          )
        ).rows[0].n,
      )
    : 0;
  const conversa = msg.rows[0]
    ? (await pool.query("select last_inbound_at from conversations where id=$1", [msg.rows[0].conversation_id])).rows[0]
    : null;
  return { linhas: msg.rowCount, despachos, carimbada: conversa?.last_inbound_at != null };
}

const arquivo = async () =>
  (await pool.query("select status, error_message from webhook_events_log where organization_id=$1", [ORG])).rows;
const bloqueado = async () =>
  (await pool.query("select is_blocked from contacts where organization_id=$1", [ORG])).rows.map(
    (x: { is_blocked: boolean }) => x.is_blocked,
  );
const corposDosAvisos = async () =>
  (await pool.query("select body from agent_inbox_items where organization_id=$1 and kind='event_dead'", [ORG])).rows
    .map((x: { body: string }) => x.body)
    .join("\n");
const avisos = async () =>
  (await pool.query("select title from agent_inbox_items where organization_id=$1 and kind='event_dead' order by title", [ORG]))
    .rows.map((x: { title: string }) => x.title);

beforeAll(async () => {
  const client = {
    query: async (sql: string, valores?: unknown[]) => {
      if (queda.caiu) return new Promise(() => undefined); // o processo morreu: nada mais volta
      // Leitura que falha (gatilho só recusa escrita): a consulta que contém o trecho lança.
      if (desvio && [desvio.trecho].flat().every((t) => sql.includes(t))) {
        throw Object.assign(new Error("recusa do teste"), { code: desvio.codigo });
      }
      const r = await pool.query(sql, valores);
      if (queda.depoisDe && queda.depoisDe.test(sql)) {
        queda.depoisDe = null;
        queda.caiu = true;
        return new Promise(() => undefined); // gravou, e a resposta nunca chega ao código
      }
      return r;
    },
  };
  banco.client = routingPgSupabase(client as unknown as Pool).client;
  await pool.query("insert into organizations (id, slug, legal_name, display_name) values ($1, 'meta-6301', 'Org', 'Org')", [
    ORG,
  ]);
  await pool.query(
    `insert into channel_sessions (id, organization_id, webhook_path_token, webhook_secret_encrypted, status,
                                   provider, meta_phone_number_id, meta_waba_id)
     values ($1, $2, $3, '\\xab', 'WORKING', 'meta_cloud', $4, $5)`,
    [SESSAO, ORG, TOKEN, NUMERO, WABA],
  );
});

beforeEach(async () => {
  desvio = null;
  queda.depoisDe = null;
  queda.caiu = false;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await pool.query("delete from agent_inbox_items where organization_id=$1", [ORG]);
  await pool.query("delete from webhook_events_log where organization_id=$1", [ORG]);
  await pool.query("delete from event_log where organization_id=$1", [ORG]);
  await pool.query("delete from messages where organization_id=$1", [ORG]);
  await pool.query("delete from conversations where organization_id=$1", [ORG]);
  await pool.query("delete from contacts where organization_id=$1", [ORG]);
});

afterAll(async () => {
  await pool.end();
});

describe("#6301: a entrega que cai depois de gravar a mensagem", () => {
  it("controle: sem queda, a entrega roda tudo, marca o fim e fecha o arquivo; a reentrega não repete nada", async () => {
    expect((await entregar(corpoDe("wamid.C0"))).corpo.outcomes).toEqual(["ingested"]);
    expect(await estado("wamid.C0")).toEqual({ linhas: 1, despachos: 1, carimbada: true, marca: "concluida" });
    expect(await arquivo()).toEqual([{ status: "processed", error_message: null }]);

    expect((await entregar(corpoDe("wamid.C0"))).corpo.outcomes).toEqual(["duplicate"]);
    await rodarOReplay();
    expect(await estado("wamid.C0")).toEqual({ linhas: 1, despachos: 1, carimbada: true, marca: "concluida" });
    expect(await avisos()).toEqual([]);
  });

  it("queda logo depois do INSERT: a reentrega não fecha o arquivo, e o replay roda os efeitos uma vez", async () => {
    await entregarECair(corpoDe("wamid.Q1"), INSERT_DA_MENSAGEM);

    expect((await entregar(corpoDe("wamid.Q1"))).corpo.outcomes).toEqual(["duplicate"]);
    expect(await estado("wamid.Q1")).toEqual({ linhas: 1, despachos: 0, carimbada: false, marca: "nenhuma" });
    expect(await arquivo()).toEqual([{ status: "received", error_message: null }]);

    expect(await rodarOReplay()).toMatchObject({ lidas: 1, processadas: 1 });
    expect(await estado("wamid.Q1")).toEqual({ linhas: 1, despachos: 1, carimbada: true, marca: "concluida" });
    expect(await arquivo()).toEqual([{ status: "processed", error_message: null }]);
    expect(await avisos()).toEqual([]);

    // A rodada seguinte não acha mais nada.
    expect(await rodarOReplay()).toMatchObject({ lidas: 0 });
    expect((await estado("wamid.Q1")).despachos).toBe(1);
  });

  it("PARAR com queda logo depois do INSERT: o replay bloqueia o contato", async () => {
    await entregarECair(corpoDe("wamid.P1", "PARAR"), INSERT_DA_MENSAGEM);
    expect((await entregar(corpoDe("wamid.P1", "PARAR"))).corpo.outcomes).toEqual(["duplicate"]);
    expect(await bloqueado()).toEqual([false]);

    await rodarOReplay();
    expect(await bloqueado()).toEqual([true]);
    expect((await estado("wamid.P1")).marca).toBe("concluida");
  });

  it("queda depois da marca de início: o replay não repete os efeitos, bloqueia o PARAR, carimba e avisa", async () => {
    await entregarECair(corpoDe("wamid.P2", "PARAR"), INSERT_DA_MARCA);
    expect((await entregar(corpoDe("wamid.P2", "PARAR"))).corpo.outcomes).toEqual(["duplicate"]);
    expect(await estado("wamid.P2")).toEqual({ linhas: 1, despachos: 0, carimbada: false, marca: "iniciada" });

    expect(await rodarOReplay()).toMatchObject({ lidas: 1, processadas: 1 });
    expect(await bloqueado()).toEqual([true]);
    // Só o seguro: nada de despacho, e a marca continua sem fim.
    expect(await estado("wamid.P2")).toEqual({ linhas: 1, despachos: 0, carimbada: true, marca: "iniciada" });
    expect(await arquivo()).toEqual([{ status: "processed", error_message: "retomada_so_o_seguro" }]);
    expect(await avisos()).toEqual([MENSAGEM_DO_NUMERO_OFICIAL_INTERROMPIDA.titulo]);
  });

  it("a mensagem que nem entrou: o replay a grava e roda os efeitos, como a entrega faria", async () => {
    // A entrega caiu entre o arquivo e o INSERT, e a Meta desistiu de reentregar.
    await entregarECair(corpoDe("wamid.N1"), /insert\s+into\s+("?public"?\.)?"?webhook_events_log"?/i);
    expect((await estado("wamid.N1")).linhas).toBe(0);

    await rodarOReplay();
    expect(await estado("wamid.N1")).toEqual({ linhas: 1, despachos: 1, carimbada: true, marca: "concluida" });
  });

  it("vencida (mais de 6 h): não acorda o agente; a que nem entrou vira aviso", async () => {
    await entregarECair(corpoDe("wamid.V1"), INSERT_DA_MENSAGEM);
    await entregarECair(corpoDe("wamid.V2"), /insert\s+into\s+("?public"?\.)?"?webhook_events_log"?/i);

    expect(await rodarOReplay("7 hours")).toMatchObject({ lidas: 2, processadas: 2 });
    expect(await estado("wamid.V1")).toEqual({ linhas: 1, despachos: 0, carimbada: true, marca: "nenhuma" });
    expect((await estado("wamid.V2")).linhas).toBe(0);
    expect(await avisos()).toEqual(
      [MENSAGEM_DO_NUMERO_OFICIAL_QUE_NAO_ENTROU.titulo, MENSAGEM_DO_NUMERO_OFICIAL_SEM_ATENDIMENTO.titulo].sort(),
    );
  });

  it("sem a tabela da marca (migration não aplicada): a entrega roda os efeitos como antes e fecha", async () => {
    await pool.query("alter table public.efeitos_da_entrada rename to efeitos_da_entrada_fora");
    try {
      expect((await entregar(corpoDe("wamid.F1"))).corpo.outcomes).toEqual(["ingested"]);
      const { linhas, despachos, carimbada } = await estadoSemMarca("wamid.F1");
      expect({ linhas, despachos, carimbada }).toEqual({ linhas: 1, despachos: 1, carimbada: true });
      expect(await arquivo()).toEqual([{ status: "processed", error_message: null }]);
    } finally {
      await pool.query("alter table public.efeitos_da_entrada_fora rename to efeitos_da_entrada");
    }
  });

  it("a marca falha por instabilidade: 503, nada roda sem ela, e o replay roda os efeitos uma vez", async () => {
    await pool.query(`create or replace function public.teste_recusa_marca() returns trigger language plpgsql as $$
      begin raise exception 'recusa do teste' using errcode = '57014'; end $$`);
    await pool.query(
      "create trigger teste_recusa_marca before insert on public.efeitos_da_entrada for each row execute function public.teste_recusa_marca()",
    );
    try {
      expect((await entregar(corpoDe("wamid.F2"))).status).toBe(503);
      expect(await estado("wamid.F2")).toEqual({ linhas: 1, despachos: 0, carimbada: false, marca: "nenhuma" });
      expect(await arquivo()).toEqual([{ status: "received", error_message: null }]);
    } finally {
      await pool.query("drop trigger if exists teste_recusa_marca on public.efeitos_da_entrada");
    }
    // A reentrega vira `duplicate` e não fecha; o replay acha a mensagem sem marca.
    expect((await entregar(corpoDe("wamid.F2"))).corpo.outcomes).toEqual(["duplicate"]);
    await rodarOReplay();
    expect(await estado("wamid.F2")).toEqual({ linhas: 1, despachos: 1, carimbada: true, marca: "concluida" });
  });

  it("entrega só de status não vai para o arquivo", async () => {
    const status = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{
        id: WABA,
        changes: [{
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "5511300000000", phone_number_id: NUMERO },
            statuses: [{ id: "wamid.QUALQUER", status: "delivered", timestamp: agora(), recipient_id: CLIENTE }],
          },
        }],
      }],
    });
    expect((await entregar(status)).status).toBe(200);
    expect(await arquivo()).toEqual([]);
  });

  it("outro processo reivindicou os efeitos: a entrega não roda nada e não fecha o arquivo", async () => {
    // O replay que pegou a linha com esta entrega ainda viva: a marca nasce
    // junto com a mensagem, antes de a entrega reivindicar.
    await pool.query(`create or replace function public.teste_marca_de_outro() returns trigger language plpgsql as $$
      begin insert into public.efeitos_da_entrada (message_id, organization_id) values (new.id, new.organization_id); return new; end $$`);
    await pool.query(
      "create trigger teste_marca_de_outro after insert on public.messages for each row execute function public.teste_marca_de_outro()",
    );
    try {
      expect((await entregar(corpoDe("wamid.O1"))).corpo.outcomes).toEqual(["ingested"]);
      expect(await estado("wamid.O1")).toEqual({ linhas: 1, despachos: 0, carimbada: false, marca: "iniciada" });
      expect(await arquivo()).toEqual([{ status: "received", error_message: null }]);
    } finally {
      await pool.query("drop trigger if exists teste_marca_de_outro on public.messages");
    }
  });

  it("lote com uma que terminou e uma que falhou de vez: a linha fecha como erro, com o motivo", async () => {
    const corpo = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{
        id: WABA,
        changes: [{
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "5511300000000", phone_number_id: NUMERO },
            contacts: [{ profile: { name: "Cliente" }, wa_id: CLIENTE }],
            messages: ["wamid.L1", "wamid.L2"].map((id) => ({
              from: CLIENTE, id, timestamp: agora(), type: "text", text: { body: "oi" },
            })),
          },
        }],
      }],
    });
    await pool.query(`create or replace function public.teste_recusa_l2() returns trigger language plpgsql as $$
      begin raise exception 'recusa do teste' using errcode = 'P0001'; end $$`);
    await pool.query(
      "create trigger teste_recusa_l2 before insert on public.messages for each row when (new.external_id = 'wamid.L2') execute function public.teste_recusa_l2()",
    );
    try {
      expect((await entregar(corpo)).corpo.outcomes).toEqual(["ingested", "failed"]);
      expect(await arquivo()).toEqual([
        { status: "error", error_message: "ingestao: mensagem: mensagem: recusa do teste" },
      ]);
    } finally {
      await pool.query("drop trigger if exists teste_recusa_l2 on public.messages");
    }
  });

  it("mensagem terminada e eco do app com falha permanente no mesmo lote: a linha fecha como erro, com o motivo", async () => {
    const lote = JSON.parse(corpoDe("wamid.E1"));
    lote.entry[0].changes.push({
      field: "smb_message_echoes",
      value: {
        messaging_product: "whatsapp",
        metadata: { display_phone_number: "5511300000000", phone_number_id: NUMERO },
        message_echoes: [{ from: "5511300000000", to: CLIENTE, id: "wamid.ECO1", timestamp: agora(), type: "text", text: { body: "já te atendo" } }],
      },
    });
    await pool.query(`create or replace function public.teste_recusa_eco() returns trigger language plpgsql as $$
      begin raise exception 'recusa do teste' using errcode = 'P0001'; end $$`);
    await pool.query(
      "create trigger teste_recusa_eco before insert on public.messages for each row when (new.external_id = 'wamid.ECO1') execute function public.teste_recusa_eco()",
    );
    try {
      expect((await entregar(JSON.stringify(lote))).corpo.outcomes).toEqual(["ingested", "eco:failed"]);
      expect((await estado("wamid.E1")).marca).toBe("concluida");
      expect(await arquivo()).toEqual([{ status: "error", error_message: "ingestao: eco: mensagem: recusa do teste" }]);
    } finally {
      await pool.query("drop trigger if exists teste_recusa_eco on public.messages");
    }
  });

  it("a poda apaga só a marca mais velha que o corte", async () => {
    expect((await entregar(corpoDe("wamid.M1"))).corpo.outcomes).toEqual(["ingested"]);
    expect((await entregar(corpoDe("wamid.M2"))).corpo.outcomes).toEqual(["ingested"]);
    await pool.query(
      `update efeitos_da_entrada set iniciado_em = now() - interval '8 days'
        where message_id = (select id from messages where organization_id = $1 and external_id = 'wamid.M1')`,
      [ORG],
    );
    const corte = new Date(Date.now() - 7 * 86_400_000).toISOString();
    expect(await podarMarcasDosEfeitos(banco.client as never, corte)).toBe(1);
    expect((await estado("wamid.M1")).marca).toBe("nenhuma");
    expect((await estado("wamid.M2")).marca).toBe("concluida");
  });

  it("a marca é só do servidor: anon e authenticated sem acesso, e a RLS não mostra nada mesmo com o grant de volta", async () => {
    const privilegios = await pool.query(`select
        has_table_privilege('anon', 'public.efeitos_da_entrada', 'select') a_s,
        has_table_privilege('authenticated', 'public.efeitos_da_entrada', 'select') u_s,
        has_table_privilege('authenticated', 'public.efeitos_da_entrada', 'insert') u_i,
        has_table_privilege('service_role', 'public.efeitos_da_entrada', 'select') s_s`);
    expect(privilegios.rows[0]).toEqual({ a_s: false, u_s: false, u_i: false, s_s: true });

    expect((await entregar(corpoDe("wamid.S1"))).corpo.outcomes).toEqual(["ingested"]);
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("grant select on public.efeitos_da_entrada to authenticated");
      await c.query("set local role authenticated");
      await c.query(`select set_config('request.jwt.claims', '{"sub":"${randomUuid()}"}', true)`);
      const visiveis = await c.query("select count(*)::int n from public.efeitos_da_entrada");
      expect(visiveis.rows[0].n).toBe(0);
    } finally {
      await c.query("rollback");
      c.release();
    }
    expect((await estado("wamid.S1")).marca).toBe("concluida");
  });

  it("a reivindicação é de um só: duas ao mesmo tempo, uma ganha", async () => {
    expect((await entregar(corpoDe("wamid.R1"))).corpo.outcomes).toEqual(["ingested"]);
    const { id } = (await pool.query("select id from messages where organization_id=$1", [ORG])).rows[0];
    await pool.query("delete from efeitos_da_entrada where message_id=$1", [id]);
    const ganhou = await Promise.all([
      reivindicarEfeitos(banco.client as never, ORG, id),
      reivindicarEfeitos(banco.client as never, ORG, id),
    ]);
    expect(ganhou.sort()).toEqual(["de_outro", "minha"]);
  });
});

/** Gatilho de teste que recusa a escrita com `codigo` (o PostgREST repete 40001 sozinho; 57014 não). */
async function recusarEm(tabela: string, operacao: string, codigo: string, quando = "true") {
  await pool.query(`create or replace function public.teste_recusa_replay() returns trigger language plpgsql as $$
    begin raise exception 'recusa do teste' using errcode = '${codigo}'; end $$`);
  await pool.query(
    `create trigger teste_recusa_replay before ${operacao} on public.${tabela} for each row when (${quando}) execute function public.teste_recusa_replay()`,
  );
}
async function semRecusa() {
  for (const t of ["messages", "efeitos_da_entrada", "contacts", "webhook_events_log"]) {
    await pool.query(`drop trigger if exists teste_recusa_replay on public.${t}`);
  }
}
const linhaDoArquivo = async () =>
  (await pool.query("select status, attempts, error_message from webhook_events_log where organization_id=$1", [ORG])).rows;
/** A entrega cai logo depois de arquivar: a mensagem não entrou, e a linha fica para o replay. */
const caiDepoisDoArquivo = (corpo: string) =>
  entregarECair(corpo, /insert\s+into\s+("?public"?\.)?"?webhook_events_log"?/i);

describe("#6301: o replay nos caminhos de erro", () => {
  afterEach(semRecusa);

  it("falha transitória no replay: a linha fica com o motivo e a tentativa; a rodada seguinte grava", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.T1"));
    await recusarEm("messages", "insert", "57014");
    expect(await rodarOReplay()).toMatchObject({ lidas: 1, processadas: 0, ainda_falhando: 1 });
    expect(await linhaDoArquivo()).toEqual([
      { status: "received", attempts: 1, error_message: expect.stringContaining("mensagem: recusa do teste") },
    ]);
    await semRecusa();
    expect(await rodarOReplay()).toMatchObject({ processadas: 1 });
    expect(await estado("wamid.T1")).toMatchObject({ linhas: 1, despachos: 1, marca: "concluida" });
  });

  it("na última tentativa a linha morre e a Central avisa que a mensagem não entrou", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.T2"));
    await pool.query("update webhook_events_log set attempts = $2 where organization_id = $1", [ORG, MAX_TENTATIVAS - 1]);
    await recusarEm("messages", "insert", "57014");
    expect(await rodarOReplay()).toMatchObject({ desistidas: 1, ainda_falhando: 0 });
    expect((await linhaDoArquivo())[0]).toMatchObject({ status: "dead", attempts: MAX_TENTATIVAS });
    expect(await avisos()).toEqual([MENSAGEM_DO_NUMERO_OFICIAL_QUE_NAO_ENTROU.titulo]);
  });

  it("três falhas seguidas param a rodada: a quarta linha nem é tomada", async () => {
    for (const id of ["wamid.F1", "wamid.F2", "wamid.F3", "wamid.F4"]) await caiDepoisDoArquivo(corpoDe(id));
    await recusarEm("messages", "insert", "57014");
    expect(await rodarOReplay()).toMatchObject({ lidas: 4, ainda_falhando: 3 });
    const tentativas = (await linhaDoArquivo()).map((l: { attempts: number }) => l.attempts).sort();
    expect(tentativas).toEqual([0, 1, 1, 1]);
  });

  it("linha sem corpo morre com aviso", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.T3"));
    await pool.query("update webhook_events_log set raw_body = null where organization_id = $1", [ORG]);
    expect(await rodarOReplay()).toMatchObject({ desistidas: 1 });
    expect(await linhaDoArquivo()).toEqual([{ status: "dead", attempts: 1, error_message: "replay: arquivo sem corpo" }]);
    expect(await avisos()).toEqual([MENSAGEM_DO_NUMERO_OFICIAL_QUE_NAO_ENTROU.titulo]);
  });

  it("corpo fora do contrato morre com aviso", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.T4"));
    await pool.query(`update webhook_events_log set raw_body = '{"object":"whatsapp_business_account","entry":5}' where organization_id = $1`, [ORG]);
    expect(await rodarOReplay()).toMatchObject({ desistidas: 1 });
    expect((await linhaDoArquivo())[0]).toMatchObject({ status: "dead", error_message: "replay: corpo fora do contrato" });
    expect(await avisos()).toEqual([MENSAGEM_DO_NUMERO_OFICIAL_QUE_NAO_ENTROU.titulo]);
  });

  it("canal arquivado depois do arquivo: a linha morre sem aviso (foi decisão de alguém)", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.T5"));
    await pool.query("update channel_sessions set archived_at = now() where id = $1", [SESSAO]);
    try {
      expect(await rodarOReplay()).toMatchObject({ desistidas: 1 });
      expect((await linhaDoArquivo())[0]).toMatchObject({ status: "dead", error_message: "replay: canal inexistente ou arquivado" });
      expect(await avisos()).toEqual([]);
    } finally {
      await pool.query("update channel_sessions set archived_at = null where id = $1", [SESSAO]);
    }
  });

  it("outro processo reivindicou os efeitos durante o replay: a linha espera a rodada seguinte", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.T6"));
    await pool.query(`create or replace function public.teste_marca_de_outro() returns trigger language plpgsql as $$
      begin insert into public.efeitos_da_entrada (message_id, organization_id) values (new.id, new.organization_id); return new; end $$`);
    await pool.query(
      "create trigger teste_marca_de_outro after insert on public.messages for each row execute function public.teste_marca_de_outro()",
    );
    try {
      expect(await rodarOReplay()).toMatchObject({ lidas: 1, processadas: 0, desistidas: 0 });
      expect((await linhaDoArquivo())[0]).toMatchObject({ status: "received", attempts: 1 });
    } finally {
      await pool.query("drop trigger if exists teste_marca_de_outro on public.messages");
    }
  });

  it("passado o prazo da fase, a rodada não toma linha nova", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.T7"));
    await pool.query("update webhook_events_log set received_at = now() - interval '6 minutes' where organization_id = $1", [ORG]);
    const tempos = [0, 15_000];
    const r = await retomarEntregasDaMeta(banco.client as never, new Date(), { relogio: () => tempos.shift() ?? 15_000 });
    expect(r).toMatchObject({ lidas: 1, processadas: 0 });
    expect((await linhaDoArquivo())[0]).toMatchObject({ status: "received", attempts: 0 });
  });

  it("duas rodadas ao mesmo tempo: só uma toma a linha, e os efeitos rodam uma vez", async () => {
    await entregarECair(corpoDe("wamid.T8"), INSERT_DA_MENSAGEM);
    await pool.query("update webhook_events_log set received_at = now() - interval '6 minutes' where organization_id = $1", [ORG]);
    const [a, b] = await Promise.all([
      retomarEntregasDaMeta(banco.client as never, new Date()),
      retomarEntregasDaMeta(banco.client as never, new Date()),
    ]);
    // O CAS impede as duas de tomarem com a MESMA leitura; quem a lê depois de
    // tomada pode tomá-la em seguida. Quem garante o efeito único é a marca.
    expect(a.processadas + b.processadas).toBeGreaterThanOrEqual(1);
    expect(await estado("wamid.T8")).toMatchObject({ despachos: 1, marca: "concluida" });
  });

  it("o carimbo da retomada não volta a conversa para trás", async () => {
    // A mensagem interrompida é de 2 min atrás; outra, mais nova, já carimbou.
    const antiga = String(Math.floor(Date.now() / 1000) - 120);
    await entregarECair(corpoDe("wamid.C1", "oi", antiga), INSERT_DA_MARCA);
    expect((await entregar(corpoDe("wamid.C2", "e aí?"))).corpo.outcomes).toEqual(["ingested"]);
    // `fn_mark_conversation_message` já não recua `last_inbound_at` (greatest);
    // o que a guarda evita é somar mais uma não lida e mexer na espera.
    const conversa = async () =>
      (
        await pool.query(
          "select last_inbound_at, unread_count_for_assignee, awaiting_since from conversations where organization_id=$1",
          [ORG],
        )
      ).rows[0];
    const antes = await conversa();
    await rodarOReplay();
    expect(await conversa()).toEqual(antes);
    expect(await avisos()).toEqual([MENSAGEM_DO_NUMERO_OFICIAL_INTERROMPIDA.titulo]);
  });

  it("controle do carimbo: sem mensagem mais nova, a retomada carimba e soma a não lida", async () => {
    await entregarECair(corpoDe("wamid.C3"), INSERT_DA_MARCA);
    await rodarOReplay();
    const c = (await pool.query("select last_inbound_at, unread_count_for_assignee from conversations where organization_id=$1", [ORG]))
      .rows[0];
    expect(c.last_inbound_at).not.toBeNull();
    expect(c.unread_count_for_assignee).toBe(1);
  });

  it("queda depois do fim dos efeitos e antes de fechar o arquivo: o replay só fecha", async () => {
    await entregarECair(corpoDe("wamid.T16"), /update\s+("?public"?\.)?"?efeitos_da_entrada"?/i);
    expect(await estado("wamid.T16")).toMatchObject({ despachos: 1, marca: "concluida" });
    expect(await rodarOReplay()).toMatchObject({ processadas: 1 });
    expect(await estado("wamid.T16")).toMatchObject({ despachos: 1, marca: "concluida" });
    expect(await linhaDoArquivo()).toEqual([{ status: "processed", attempts: 1, error_message: null }]);
    expect(await avisos()).toEqual([]);
  });

  it("o banco recusa tomar a linha: conta como falha, a linha fica intacta, e três seguidas param a rodada", async () => {
    for (const id of ["wamid.T17", "wamid.T18", "wamid.T19", "wamid.T20"]) await caiDepoisDoArquivo(corpoDe(id));
    await recusarEm("webhook_events_log", "update", "57014", "new.attempts <> old.attempts");
    expect(await rodarOReplay()).toMatchObject({ lidas: 4, processadas: 0, ainda_falhando: 3 });
    for (const l of await linhaDoArquivo()) expect(l).toMatchObject({ status: "received", attempts: 0 });
  });

  it("na retomada, a leitura da mensagem gravada falha: a linha fica para a rodada seguinte", async () => {
    await entregarECair(corpoDe("wamid.T21"), INSERT_DA_MENSAGEM);
    desvio = { trecho: ['from "messages"', '"external_id"='], codigo: "57014" };
    expect(await rodarOReplay()).toMatchObject({ processadas: 0, ainda_falhando: 1 });
    expect((await linhaDoArquivo())[0]).toMatchObject({ status: "received", error_message: expect.stringContaining("retomada:") });
  });

  it("na retomada, a leitura da marca falha: a linha fica para a rodada seguinte", async () => {
    await entregarECair(corpoDe("wamid.T22"), INSERT_DA_MENSAGEM);
    desvio = { trecho: ["select * from", "efeitos_da_entrada"], codigo: "57014" };
    expect(await rodarOReplay()).toMatchObject({ processadas: 0, ainda_falhando: 1 });
    expect((await linhaDoArquivo())[0]).toMatchObject({ status: "received", error_message: expect.stringContaining("retomada:") });
    expect((await estado("wamid.T22")).despachos).toBe(0);
  });

  it("o mesmo id gravado como SAÍDA: a retomada não roda efeito de entrada", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.T9"));
    expect((await entregar(corpoDe("wamid.OUTRA"))).corpo.outcomes).toEqual(["ingested"]);
    await pool.query(
      `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, external_id, sent_at)
       select organization_id, conversation_id, channel_session_id, contact_id, 'text', 'outbound', 'sent', 'user', 'wamid.T9', now()
         from messages where organization_id=$1 and external_id='wamid.OUTRA'`,
      [ORG],
    );
    await pool.query("update webhook_events_log set received_at = now() - interval '6 minutes' where organization_id=$1 and status='received'", [ORG]);
    expect(await retomarEntregasDaMeta(banco.client as never, new Date())).toMatchObject({ processadas: 1 });
    expect(await estado("wamid.T9")).toMatchObject({ despachos: 0, marca: "nenhuma" });
    expect(await avisos()).toEqual([]);
  });

  it("na retomada, a reivindicação perdida não roda nada", async () => {
    await entregarECair(corpoDe("wamid.T10"), INSERT_DA_MENSAGEM);
    await recusarEm("efeitos_da_entrada", "insert", "23505");
    expect(await rodarOReplay()).toMatchObject({ processadas: 1 });
    expect(await estado("wamid.T10")).toEqual({ linhas: 1, despachos: 0, carimbada: false, marca: "nenhuma" });
  });

  it("na retomada, a reivindicação que falha por instabilidade deixa a linha para a rodada seguinte", async () => {
    await entregarECair(corpoDe("wamid.T11"), INSERT_DA_MENSAGEM);
    await recusarEm("efeitos_da_entrada", "insert", "57014");
    expect(await rodarOReplay()).toMatchObject({ processadas: 0, ainda_falhando: 1 });
    expect((await linhaDoArquivo())[0]).toMatchObject({ status: "received", error_message: expect.stringContaining("retomada:") });
  });

  it("no ramo seguro, o pedido de sair que não grava deixa a linha para a rodada seguinte", async () => {
    await entregarECair(corpoDe("wamid.T12", "PARAR"), INSERT_DA_MARCA);
    await recusarEm("contacts", "update", "57014");
    expect(await rodarOReplay()).toMatchObject({ processadas: 0, ainda_falhando: 1 });
    expect((await linhaDoArquivo())[0]).toMatchObject({ status: "received", error_message: expect.stringContaining("retomada:") });
    await semRecusa();
    await rodarOReplay();
    expect(await bloqueado()).toEqual([true]);
  });

  it("sem a tabela da marca, o replay não sabe até onde foi: só o seguro, e avisa", async () => {
    await entregarECair(corpoDe("wamid.T13", "PARAR"), INSERT_DA_MENSAGEM);
    await pool.query("alter table public.efeitos_da_entrada rename to efeitos_da_entrada_fora");
    try {
      await rodarOReplay();
      expect(await bloqueado()).toEqual([true]);
      expect(await avisos()).toEqual([MENSAGEM_DO_NUMERO_OFICIAL_INTERROMPIDA.titulo]);
      const { despachos } = await estadoSemMarca("wamid.T13");
      expect(despachos).toBe(0);
    } finally {
      await pool.query("alter table public.efeitos_da_entrada_fora rename to efeitos_da_entrada");
    }
  });

  it("o fim dos efeitos que não grava: a entrega fecha o arquivo e a marca fica sem fim", async () => {
    await recusarEm("efeitos_da_entrada", "update", "57014");
    expect((await entregar(corpoDe("wamid.T14"))).corpo.outcomes).toEqual(["ingested"]);
    expect(await estado("wamid.T14")).toMatchObject({ despachos: 1, marca: "iniciada" });
    expect(await arquivo()).toEqual([{ status: "processed", error_message: null }]);
  });

  it("o arquivo da entrega aceita recusado pelo banco: a entrega segue como antes, sem linha", async () => {
    await recusarEm("webhook_events_log", "insert", "P0001", "new.status = 'received'");
    expect((await entregar(corpoDe("wamid.T15"))).corpo.outcomes).toEqual(["ingested"]);
    expect(await estado("wamid.T15")).toMatchObject({ despachos: 1, marca: "concluida" });
    expect(await arquivo()).toEqual([]);
  });
});

describe("#6301: sem retomada, a marca não segura os efeitos; e o que a Central lê", () => {
  afterEach(semRecusa);

  it("sem retomada (a entrada do Datafy): a marca instável não impede os efeitos", async () => {
    const leitura = lerEnvelopeMeta(corpoDe("wamid.D1"));
    if (!leitura.ok) throw new Error("corpo de teste fora do contrato");
    const [e] = parseMetaWebhook(leitura.envelope).filter((x): x is InboundMessageEvent => x.kind === "inbound_message");
    await recusarEm("efeitos_da_entrada", "insert", "57014");
    const r = await ingestMetaInbound(banco.client as never, e!, { organizationId: ORG, channelSessionId: SESSAO });
    expect(r).toMatchObject({ status: "ingested", efeitos: "concluidos" });
    expect(await estado("wamid.D1")).toMatchObject({ despachos: 1, carimbada: true, marca: "nenhuma" });
  });

  it("arquivo e marca recusados na mesma entrega da Meta: os efeitos rodam como antes", async () => {
    await recusarEm("webhook_events_log", "insert", "P0001", "new.status = 'received'");
    await pool.query(`create or replace function public.teste_recusa_marca2() returns trigger language plpgsql as $$
      begin raise exception 'recusa do teste' using errcode = '57014'; end $$`);
    await pool.query(
      "create trigger teste_recusa_marca2 before insert on public.efeitos_da_entrada for each row execute function public.teste_recusa_marca2()",
    );
    try {
      expect((await entregar(corpoDe("wamid.D2"))).corpo.outcomes).toEqual(["ingested"]);
      expect(await estado("wamid.D2")).toMatchObject({ despachos: 1, carimbada: true, marca: "nenhuma" });
      expect(await arquivo()).toEqual([]);
    } finally {
      await pool.query("drop trigger if exists teste_recusa_marca2 on public.efeitos_da_entrada");
    }
  });

  it("o cliente volta a uma conversa já carimbada: a retomada da mensagem nova avança a janela", async () => {
    const antiga = String(Math.floor(Date.now() / 1000) - 3600);
    expect((await entregar(corpoDe("wamid.V0", "oi", antiga))).corpo.outcomes).toEqual(["ingested"]);
    const antes = (await pool.query("select last_inbound_at from conversations where organization_id=$1", [ORG])).rows[0];
    await entregarECair(corpoDe("wamid.V9"), INSERT_DA_MARCA);
    await rodarOReplay();
    const depois = (await pool.query("select last_inbound_at from conversations where organization_id=$1", [ORG])).rows[0];
    expect(new Date(depois.last_inbound_at).getTime()).toBeGreaterThan(new Date(antes.last_inbound_at).getTime());
  });

  it("a leitura da mensagem falha na vencida: a linha fica para a rodada seguinte, sem aviso falso de que não entrou", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.R1"));
    desvio = { trecho: '"external_id"=', codigo: "57014" };
    expect(await rodarOReplay("7 hours")).toMatchObject({ processadas: 0, ainda_falhando: 1 });
    expect(await avisos()).toEqual([]);
    expect((await linhaDoArquivo())[0]).toMatchObject({ status: "received", error_message: expect.stringContaining("mensagem não lida") });
  });

  it("a leitura da sessão falha: a linha fica para a rodada seguinte", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.R2"));
    desvio = { trecho: ["channel_sessions", '"provider"='], codigo: "57014" };
    expect(await rodarOReplay()).toMatchObject({ processadas: 0, ainda_falhando: 1 });
    expect((await linhaDoArquivo())[0]).toMatchObject({ status: "received", error_message: expect.stringContaining("sessão não lida") });
  });

  it("falha permanente no replay: a linha fecha e a Central avisa que a mensagem não entrou", async () => {
    await caiDepoisDoArquivo(corpoDe("wamid.R3"));
    await recusarEm("messages", "insert", "P0001");
    expect(await rodarOReplay()).toMatchObject({ processadas: 1 });
    expect(await avisos()).toEqual([MENSAGEM_DO_NUMERO_OFICIAL_QUE_NAO_ENTROU.titulo]);
    expect(await corposDosAvisos()).toContain("a mensagem não entrou dentro da janela de reprocessamento");
  });

  it("o motivo que a Central mostra: interrompida na janela, e vencida com a mensagem gravada", async () => {
    await entregarECair(corpoDe("wamid.R4"), INSERT_DA_MARCA);
    await rodarOReplay();
    expect(await corposDosAvisos()).toContain(
      "a entrega caiu no meio dos efeitos da mensagem; só o que é seguro repetir foi refeito",
    );
    await pool.query("delete from agent_inbox_items where organization_id=$1", [ORG]);
    await entregarECair(corpoDe("wamid.R5"), INSERT_DA_MARCA);
    await rodarOReplay("7 hours");
    expect(await avisos()).toEqual([MENSAGEM_DO_NUMERO_OFICIAL_SEM_ATENDIMENTO.titulo]);
    expect(await corposDosAvisos()).toContain(
      "passou da janela de reprocessamento com a mensagem gravada e os efeitos sem fim",
    );
  });
});
