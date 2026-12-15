/**
 * O cron `rodizio-devolucao` não tira a conversa de quem respondeu (ou a recebeu
 * de novo) DEPOIS de ele ler as mensagens.
 *
 * O cron lê a última resposta humana e, idas ao banco depois, solta o dono. A
 * resposta que entra nesse meio não pode passar: o envio pela tela grava a linha
 * em `messages` ANTES de chamar o provedor e só carimba `conversations.last_outbound_at`
 * depois dele — então quem olha só a conversa não vê a resposta durante o envio.
 * O eco do celular faz o mesmo (linha primeiro, carimbo depois).
 *
 * A intercalação é forçada: o adaptador segura a chamada do release e, antes dela,
 * grava o fato que acontece "no meio" pelo Postgres real. Funções, gatilhos e
 * tabelas são os da baseline.
 *
 * Controles positivos: sem resposta a conversa É devolvida; a fala da IA no meio
 * NÃO segura a devolução (só gente conta, a mesma régua do cron).
 *
 * ## #6123 — "resposta humana" é UMA régua, a da 9698
 *
 * Medido na `main` (43f88afd4a): as duas camadas deste cron — o filtro da rota e
 * o `exists` da `fn_conversation_release_if_unanswered` (9683) — perguntavam só
 * `sent_via in ('user','external_device')`. Com isso, três coisas que NÃO são
 * alguém respondendo seguravam a conversa (reação de emoji, aviso de sistema do
 * aparelho e histórico importado depois da entrega) e uma que É (envio por token
 * em nome de uma pessoa, que sai com `sent_via = 'system'` e
 * `sent_on_behalf_of_user_id`) escapava — a conversa saía de quem respondeu.
 *
 * Os casos abaixo cobrem as DUAS camadas de propósito: os que gravam ANTES do
 * cron medem o filtro da rota; os que gravam no MEIO (depois da leitura, antes do
 * release) só podem ser barrados pela função no banco. Consertar uma camada só
 * deixa metade desta tabela como estava.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

import { devolverConversasAoRodizio } from "@/app/api/v1/cron/rodizio-devolucao/route";
import { CHAVE_DA_DEVOLUCAO_AO_RODIZIO } from "@/lib/escalacao/devolucao-ao-rodizio";

import { routingPgSupabase } from "../support/routing-pg-supabase";
import {
  GOV_AGENT_A as ana,
  GOV_AGENT_B as bia,
  GOV_ORG as org,
  GOV_SESSION as canal,
  seedGov,
} from "./gov-helpers";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 5,
});
const query = (text: string, args: unknown[] = []) => pool.query(text, args);

const CONTATO = "eeeeeeee-7777-4000-8000-000000000001";
const CONVERSA = "eeeeeeee-8888-4000-8000-000000000001";

const conversa = async () =>
  (
    await query("select assigned_to_user_id, metadata from conversations where organization_id=$1 and id=$2", [
      org,
      CONVERSA,
    ])
  ).rows[0] as { assigned_to_user_id: string | null; metadata: Record<string, unknown> };

/** Grava uma saída na conversa SEM tocar `conversations` — como a tela antes do provedor. */
const saida = (
  sentVia: "user" | "external_device" | "ai" | "crm" | "system",
  extras: { tipo?: string; emNomeDe?: string | null; importada?: boolean } = {},
) =>
  query(
    `insert into public.messages
       (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, sent_on_behalf_of_user_id, metadata, body)
     values ($1,$2,$3,$4,$5,'outbound','sent',$6,$7,$8::jsonb,'oi, já vou te atender')`,
    [
      org,
      CONVERSA,
      canal,
      CONTATO,
      extras.tipo ?? "text",
      sentVia,
      extras.emNomeDe ?? null,
      JSON.stringify(extras.importada ? { historico_importado: "true" } : {}),
    ],
  );

/**
 * A mensagem do cliente como a ingestão do WAHA a grava (`lib/waha/ingest.ts`):
 * `sent_via = 'external_device'` também na ENTRADA. Só a direção a separa da fala
 * do atendente pelo celular — é ela que este controle prende.
 */
const entrada = () =>
  query(
    `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, body)
     values ($1,$2,$3,$4,'text','inbound','received','external_device','alguém aí?')`,
    [org, CONVERSA, canal, CONTATO],
  );

/** A entrega do rodízio pela porta real: `fn_channel_routing_claim` chama esta mesma função com `routing`. */
const entregar = () => query("select * from public.fn_conversation_assign($1,$2,$3,'routing')", [org, CONVERSA, ana]);

/** O cron roda 10 min depois da entrega (prazo 5): o relógio anda pelo `agora`, sem recuar dado. */
const DEPOIS_DO_PRAZO = 10 * 60_000;

/** Roda o cron; `noMeio` acontece depois da leitura das mensagens e antes do release. */
async function rodarCron(noMeio?: () => Promise<unknown>) {
  const adapter = routingPgSupabase(pool);
  const rpc = adapter.client.rpc.bind(adapter.client);
  // A PRIMEIRA RPC desta conversa é o release (antes e depois do conserto); o
  // pedido de rodízio vem depois dele. Não amarra o gancho ao nome da função.
  let pendente = noMeio;
  (adapter.client as unknown as { rpc: typeof rpc }).rpc = (async (nome: string, args: Record<string, unknown>) => {
    if (pendente && args.p_conversation_id === CONVERSA) {
      const agora = pendente;
      pendente = undefined;
      await agora();
    }
    return rpc(nome, args);
  }) as unknown as typeof rpc;
  const resultado = await devolverConversasAoRodizio(adapter.client, "teste-rodizio", new Date(Date.now() + DEPOIS_DO_PRAZO));
  expect(adapter.errors).toEqual([]);
  // O gancho rodou: sem isto, um verde poderia ser o fato "do meio" nunca acontecendo.
  expect(pendente).toBeUndefined();
  return resultado;
}

beforeAll(() => seedGov());
afterAll(() => pool.end());

beforeEach(async () => {
  await query(
    `update organizations
        set settings = jsonb_set(coalesce(settings,'{}'::jsonb), '{routing}', '{"mode":"round_robin","unanswered_return_minutes":5}')
      where id=$1`,
    [org],
  );
  await query(
    `insert into public.contacts (id, organization_id, display_name, contact_type)
     values ($1,$2,'Rodizio Cliente','cliente') on conflict (id) do nothing`,
    [CONTATO, org],
  );
  // Na fila, sem dono; cada caso faz a entrega à Ana pela função real.
  await query(
    `insert into public.conversations
       (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assignee_kind, assigned_at)
     values ($1,$2,$3,$4,'open',null,null,null)
     on conflict (id) do update set status='open', assigned_to_user_id=null,
       assignee_kind=null, assigned_at=null, metadata='{}'::jsonb`,
    [CONVERSA, org, CONTATO, canal],
  );
  await query("delete from public.messages where conversation_id=$1", [CONVERSA]);
  await query("delete from public.conversation_assignment_events where conversation_id=$1", [CONVERSA]);
});

describe("rodizio-devolucao confere a resposta no momento de soltar", () => {
  it("controle: sem resposta, a conversa volta à fila e a marca fica", async () => {
    await entregar();
    const r = await rodarCron();
    expect(r.devolvidas).toBe(1);
    const c = await conversa();
    expect(c.assigned_to_user_id).toBeNull();
    expect(c.metadata[CHAVE_DA_DEVOLUCAO_AO_RODIZIO]).toBeDefined();
  });

  it("controle: a fala da IA no meio não segura a devolução", async () => {
    await entregar();
    const r = await rodarCron(() => saida("ai"));
    expect(r.devolvidas).toBe(1);
    expect((await conversa()).assigned_to_user_id).toBeNull();
  });

  it("controle: o cliente escreveu depois da entrega e ninguém respondeu — devolve", async () => {
    await entregar();
    await entrada();
    const r = await rodarCron();
    expect(r.devolvidas).toBe(1);
    expect((await conversa()).assigned_to_user_id).toBeNull();
  });

  it("controle: resposta humana de ANTES da entrega não segura a devolução", async () => {
    await saida("user");
    await entregar();
    const r = await rodarCron();
    expect(r.devolvidas).toBe(1);
    expect((await conversa()).assigned_to_user_id).toBeNull();
  });

  it("resposta pela tela depois da leitura: a conversa fica com quem respondeu", async () => {
    await entregar();
    const r = await rodarCron(() => saida("user"));
    expect(r.devolvidas).toBe(0);
    const c = await conversa();
    expect(c.assigned_to_user_id).toBe(ana);
    expect(c.metadata[CHAVE_DA_DEVOLUCAO_AO_RODIZIO]).toBeUndefined();
  });

  it("resposta pelo celular depois da leitura: a conversa fica com quem respondeu", async () => {
    await entregar();
    const r = await rodarCron(() => saida("external_device"));
    expect(r.devolvidas).toBe(0);
    expect((await conversa()).assigned_to_user_id).toBe(ana);
  });

  it("transferida e devolvida à mesma pessoa depois da varredura: não é a entrega do rodízio", async () => {
    await entregar();
    const r = await rodarCron(async () => {
      await query("select * from public.fn_conversation_assign($1,$2,$3,'transfer')", [org, CONVERSA, bia]);
      await query("select * from public.fn_conversation_assign($1,$2,$3,'transfer')", [org, CONVERSA, ana]);
    });
    expect(r.devolvidas).toBe(0);
    expect((await conversa()).assigned_to_user_id).toBe(ana);
  });
});

/**
 * #6123 — a régua de "resposta humana" do rodízio passa a ser a MESMA da
 * `fn_conversation_return_to_ai` (9698) e do gatilho da 0686:
 *
 *   (sent_via in ('user','crm','external_device') or sent_on_behalf_of_user_id is not null)
 *   and type not in ('reaction','system')
 *   and coalesce(metadata->>'historico_importado','') <> 'true'
 *
 * A seção mede as DUAS camadas: a rota (`ultimaRespostaHumana`) nos casos que
 * gravam antes do cron, e a função no banco nos que gravam no MEIO — depois da
 * varredura e antes do release, a janela que só o `exists` sob o lock fecha.
 */
describe("rodizio-devolucao: reação, importado e envio em nome de uma pessoa (#6123)", () => {
  /** O que "respondeu" significa no fim: a conversa fica com ela, e sem marca. */
  const ficaComAPessoa = async () => {
    const c = await conversa();
    expect(c.assigned_to_user_id).toBe(ana);
    expect(c.metadata[CHAVE_DA_DEVOLUCAO_AO_RODIZIO]).toBeUndefined();
  };

  /** O que "não respondeu" significa no fim: a conversa volta à fila, com a marca. */
  const voltaAoRodizio = async () => {
    const c = await conversa();
    expect(c.assigned_to_user_id).toBeNull();
    expect(c.metadata[CHAVE_DA_DEVOLUCAO_AO_RODIZIO]).toBeDefined();
  };

  // ── a ROTA ────────────────────────────────────────────────────────────────
  it("reação de emoji depois da entrega não é resposta: a conversa volta ao rodízio", async () => {
    await entregar();
    await saida("user", { tipo: "reaction" });
    const r = await rodarCron();
    expect(r.devolvidas).toBe(1);
    await voltaAoRodizio();
  });

  it("histórico importado depois da entrega não é resposta: a conversa volta ao rodízio", async () => {
    await entregar();
    await saida("external_device", { importada: true });
    const r = await rodarCron();
    expect(r.devolvidas).toBe(1);
    await voltaAoRodizio();
  });

  it("envio por token em nome da pessoa conta como resposta: a conversa fica com ela", async () => {
    await entregar();
    // É a linha que `_handler.ts` grava quando o token de API envia em nome de alguém:
    // `sent_via = 'system'` e `sent_on_behalf_of_user_id` preenchido.
    await saida("system", { emNomeDe: ana });
    const r = await rodarCron();
    expect(r.devolvidas).toBe(0);
    await ficaComAPessoa();
  });

  it("linha com a origem `crm` também é fala da equipe: a conversa fica com ela", async () => {
    await entregar();
    await saida("crm");
    const r = await rodarCron();
    expect(r.devolvidas).toBe(0);
    await ficaComAPessoa();
  });

  // ── O BANCO (sob o lock) ──────────────────────────────────────────────────
  it("sob o lock: reação gravada no meio não segura a devolução", async () => {
    await entregar();
    const r = await rodarCron(() => saida("user", { tipo: "reaction" }));
    expect(r.devolvidas).toBe(1);
    await voltaAoRodizio();
  });

  it("sob o lock: aviso de sistema do aparelho gravado no meio não segura a devolução", async () => {
    await entregar();
    const r = await rodarCron(() => saida("external_device", { tipo: "system" }));
    expect(r.devolvidas).toBe(1);
    await voltaAoRodizio();
  });

  it("sob o lock: histórico importado no meio não segura a devolução", async () => {
    await entregar();
    const r = await rodarCron(() => saida("external_device", { importada: true }));
    expect(r.devolvidas).toBe(1);
    await voltaAoRodizio();
  });

  it("sob o lock: envio em nome da pessoa gravado no meio segura a conversa com ela", async () => {
    await entregar();
    const r = await rodarCron(() => saida("system", { emNomeDe: ana }));
    expect(r).toMatchObject({ devolvidas: 0, falhas: 0 });
    await ficaComAPessoa();
  });
});
