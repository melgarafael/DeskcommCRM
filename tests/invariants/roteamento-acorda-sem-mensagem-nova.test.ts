import { randomUUID } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/atendimento/fronteira-server", () => ({ guardServiceEffect: vi.fn(async () => {}) }));
vi.mock("@/lib/leads/agent-activity", () => ({
  emitAgentActivityForContact: vi.fn(async () => ({ routed: true })),
}));
vi.mock("@/lib/agent-engine/cron/scheduler", () => ({ cancelPendingCronsForLead: vi.fn(async () => {}) }));

import { performHumanHandoff } from "@/lib/agent-engine/agent/human-handoff";

/**
 * A DISTRIBUIÇÃO ACORDA SEM MENSAGEM NOVA DO CLIENTE (#5684).
 *
 * ─── O buraco que o teto do #5683 deixou ────────────────────────────────────
 *
 * Depois do #5683, a conversa sem atendente elegível para de ser retentada: ela
 * só volta à distribuição quando um evento emite pedido novo. Faltavam dois
 * eventos, e é cada um deles que este arquivo mede:
 *
 *   1. A PASSAGEM PARA HUMANO que não nasce de mensagem do cliente. A passagem
 *      da IA (`performHumanHandoff`) não chamava `fn_request_channel_routing`;
 *      quem pedia era o ramo de `last_handoff_at` do gatilho de atribuição, e só
 *      no número com `ai_wait_minutes` (#3966). O caso que volta a pedir pessoa
 *      (`agent_cases` em `awaiting_human`/`escalated`) também não pedia.
 *   2. A VAGA LIBERADA AO FECHAR uma conversa. Fechar devolve capacidade ao
 *      atendente, mas nenhuma conversa que esperava era acordada — caso que
 *      nunca teve gatilho próprio.
 *
 * ─── O que se cobra ─────────────────────────────────────────────────────────
 *
 * UM pedido, nascido pela porta única (`fn_request_channel_routing`, que o
 * índice único parcial deduplica), e SÓ onde a distribuição automática vale —
 * a mesma régua do gatilho da mensagem nova (migration 9347): destino padrão do
 * número, ou modo efetivo (número, senão organização) em rodízio/menor carga.
 * Fora disso o worker fecharia o pedido sem entregar, e ele não nasce.
 *
 * A passagem é medida pela FUNÇÃO DE VERDADE (`performHumanHandoff`), com o
 * pool ligado no Postgres do harness — o dublê provaria a chamada, e não o
 * efeito; o UPDATE cru provaria o gatilho, e não que a passagem o alcança.
 */
const ORG = "5a5a0000-0000-4000-8000-000000000001";
const OUTRA_ORG = "5a5a0000-0000-4000-8000-000000000002";
const SESSAO = "5a5a2222-0000-4000-8000-000000000001";
const SESSAO_DA_OUTRA = "5a5a2222-0000-4000-8000-000000000002";
const DONO = "5a5a1111-0000-4000-8000-000000000001";
const MEMBRO_DA_OUTRA_ORG = "5a5a1111-0000-4000-8000-000000000002";

const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 5,
});
const query = (text: string, args: unknown[] = []) => pool.query(text, args);

/** O logger do motor: este arquivo mede o banco, não a linha de log. */
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Parameters<
  typeof performHumanHandoff
>[2]["log"];

beforeAll(async () => {
  await query(
    `insert into auth.users(id,email) values ($1,'rdn-dono@invariant.test'),($2,'rdn-outra@invariant.test')
     on conflict do nothing`,
    [DONO, MEMBRO_DA_OUTRA_ORG],
  );
  await query(
    `insert into organizations(id,slug,legal_name,display_name) values
       ($1,'rdn-inv','RDN Invariant','RDN Inv'),($2,'rdn-outra','Outra RDN','Outra RDN')
     on conflict do nothing`,
    [ORG, OUTRA_ORG],
  );
  await query(
    `insert into user_organizations(organization_id,user_id,role,accepted_at)
     values ($1,$2,'agent',now()),($3,$4,'admin',now()) on conflict do nothing`,
    [ORG, DONO, OUTRA_ORG, MEMBRO_DA_OUTRA_ORG],
  );
  await query(
    `do $rdn$ begin
       insert into channel_sessions(id,organization_id,waha_session_name,webhook_secret_encrypted)
         values ('${SESSAO}','${ORG}','rdn-inv','\\x00'::bytea),
                ('${SESSAO_DA_OUTRA}','${OUTRA_ORG}','rdn-outra','\\x00'::bytea);
     exception when unique_violation then null; end $rdn$;`,
  );
  // O modo importa: `manual` (o padrão da organização) não pede — os casos
  // negativos usam uma regra por número para provar que a régua é lida.
  await query(
    `update organizations set settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{routing}',
       '{"mode":"round_robin","max_retries":5,"backoff_seconds":60}'::jsonb) where id=$1`,
    [ORG],
  );
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await query("delete from event_log where organization_id=$1", [ORG]);
  await query("delete from channel_routing_policies where organization_id=$1", [ORG]);
  await query("delete from agent_cases where organization_id=$1", [ORG]);
  await query("delete from attendant_availability where organization_id=$1", [ORG]);
  await query(
    `update organizations set settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{routing,mode}',to_jsonb('round_robin'::text))
      where id=$1`,
    [ORG],
  );
});

/**
 * Conversa nova com dono/estado controlados pelo caso. O pedido que o INSERT
 * dela cria (`trg_conversation_routing_requested`) é consumido ANTES do caso —
 * como fica depois de o worker drenar sem conseguir distribuir —, porque o que
 * se mede aqui é o evento seguinte.
 */
async function conversa(
  opts: { status?: string; dono?: string | null; grupo?: boolean; org?: string; sessao?: string } = {},
) {
  const org = opts.org ?? ORG;
  const contact = randomUUID();
  const id = randomUUID();
  await query("insert into contacts(id,organization_id,display_name) values($1,$2,'Cliente RDN')", [contact, org]);
  await query(
    `insert into conversations(id,organization_id,contact_id,channel_session_id,status,is_group,assigned_to_user_id,assigned_at)
     values($1,$2,$3,$4,$5,$6,$7,case when $7::uuid is null then null else clock_timestamp() end)`,
    [id, org, contact, opts.sessao ?? SESSAO, opts.status ?? "open", opts.grupo ?? false, opts.dono ?? null],
  );
  await query(
    `update event_log set status='done'
      where organization_id=$1 and entity_id=$2 and event_type='conversation.routing_requested'`,
    [org, id],
  );
  return { id, contact };
}

/** Os pedidos de roteamento DESTA conversa, na ordem em que nasceram. */
async function pedidos(conversation: string, org = ORG) {
  const { rows } = await query(
    `select status, attempts, payload from event_log
      where organization_id=$1 and event_type='conversation.routing_requested' and entity_id=$2
      order by created_at, id`,
    [org, conversation],
  );
  return rows as Array<{ status: string; attempts: number; payload: Record<string, unknown> }>;
}

/** O pedido VIVO da conversa (na fila ou em processamento). */
async function vivo(conversation: string, org = ORG) {
  const { rows } = await query(
    `select id, status, attempts, payload from event_log
      where organization_id=$1 and event_type='conversation.routing_requested' and entity_id=$2
        and status in ('pending','processing')`,
    [org, conversation],
  );
  return rows as Array<{ id: string; status: string; attempts: number; payload: Record<string, unknown> }>;
}

/** A passagem da IA de verdade, pelo pool do harness. */
async function passarParaHumano(conversation: { id: string; contact: string }) {
  await performHumanHandoff(
    pool,
    { tenantId: ORG, leadId: conversation.contact, conversationId: conversation.id },
    { reason: "passagem_tecnica", conversationSummary: "", log },
  );
}

describe("a passagem para humano sem mensagem nova acorda a distribuição (#5684)", () => {
  it("⭐ a passagem da IA (performHumanHandoff) cria UM pedido na conversa sem dono", async () => {
    // `ai_handling` é o estado de onde a passagem transiciona para `pending`: é
    // o caso do motor, não o de uma conversa que já esperava na fila.
    const conversation = await conversa({ status: "ai_handling" });
    expect(await vivo(conversation.id)).toHaveLength(0);

    await passarParaHumano(conversation);

    const abertos = await vivo(conversation.id);
    expect(
      abertos,
      "a passagem da IA não pediu distribuição: performHumanHandoff não chama fn_request_channel_routing",
    ).toHaveLength(1);
    expect(abertos[0]?.payload).toMatchObject({
      organization_id: ORG,
      conversation_id: conversation.id,
      channel_session_id: SESSAO,
    });
    expect(abertos[0]?.status).toBe("pending");
    expect(abertos[0]?.attempts).toBe(0);
    // A passagem em si continua inteira: sem dono e fora do automático.
    const { rows } = await query("select status, assigned_to_user_id, bot_silenced_until::text as silencio from conversations where id=$1", [
      conversation.id,
    ]);
    expect(rows[0]).toMatchObject({ status: "pending", assigned_to_user_id: null });
    expect(rows[0]?.silencio).toBe("infinity");
  });

  it("passagem em conversa que já tem dono humano não pede rodízio", async () => {
    const conversation = await conversa({ status: "claimed", dono: DONO });

    await passarParaHumano(conversation);

    expect(await pedidos(conversation.id)).toHaveLength(0);
  });

  it("⭐ número que NÃO distribui sozinho (organização manual, sem destino padrão) não pede", async () => {
    await query(
      `update organizations set settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{routing,mode}',to_jsonb('manual'::text))
        where id=$1`,
      [ORG],
    );
    const conversation = await conversa();

    await passarParaHumano(conversation);

    // O pedido do INSERT da conversa já foi consumido (`done`); o que não pode
    // nascer é o da passagem.
    expect(await vivo(conversation.id), "número manual sem destino padrão pediu distribuição").toHaveLength(0);
  });

  it("número manual COM destino padrão pede — ali existe para quem entregar", async () => {
    await query(
      `update organizations set settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{routing,mode}',to_jsonb('manual'::text))
        where id=$1`,
      [ORG],
    );
    await query(
      "insert into channel_routing_policies(organization_id,channel_session_id,distribution_mode,default_assignee_user_id) values($1,$2,'manual',$3)",
      [ORG, SESSAO, DONO],
    );
    const conversation = await conversa();

    await passarParaHumano(conversation);

    expect(await vivo(conversation.id)).toHaveLength(1);
  });

  it("⭐ o caso que volta a pedir pessoa (agent_cases em awaiting_human) cria UM pedido", async () => {
    const conversation = await conversa();
    expect(await vivo(conversation.id)).toHaveLength(0);

    await query(
      `insert into agent_cases(organization_id,conversation_id,status,title,summary,blocker)
       values($1,$2,'awaiting_human','Cliente pediu uma pessoa','Resumo','Aguardando gente')`,
      [ORG, conversation.id],
    );

    const abertos = await vivo(conversation.id);
    expect(
      abertos,
      "o caso em awaiting_human não pediu distribuição: falta o gatilho trg_routing_caso_pede_pessoa",
    ).toHaveLength(1);
    expect(abertos[0]?.payload).toMatchObject({ organization_id: ORG, conversation_id: conversation.id });
  });

  it("caso escalado por uma pessoa e caso que volta de awaiting_lead também pedem", async () => {
    const escalado = await conversa();
    const { rows } = await query(
      `insert into agent_cases(organization_id,conversation_id,status,title,summary,blocker)
       values($1,$2,'awaiting_lead','Cliente sumiu','Resumo','Sem resposta') returning id`,
      [ORG, escalado.id],
    );
    expect(await vivo(escalado.id)).toHaveLength(0); // awaiting_lead não pede

    await query("update agent_cases set status='escalated' where id=$1", [rows[0]?.id]);
    expect(await vivo(escalado.id)).toHaveLength(1);

    const voltou = await conversa();
    const caso = await query(
      `insert into agent_cases(organization_id,conversation_id,status,title,summary,blocker)
       values($1,$2,'awaiting_lead','Cliente sumiu','Resumo','Sem resposta') returning id`,
      [ORG, voltou.id],
    );
    expect(await vivo(voltou.id)).toHaveLength(0);

    await query("update agent_cases set status='awaiting_human' where id=$1", [caso.rows[0]?.id]);
    expect(await vivo(voltou.id)).toHaveLength(1);
  });

  it("caso resolvido, cancelado ou aberto em conversa com dono não pede nada", async () => {
    const conversation = await conversa({ status: "claimed", dono: DONO });
    const { rows } = await query(
      `insert into agent_cases(organization_id,conversation_id,status,title,summary,blocker)
       values($1,$2,'awaiting_human','Caso','Resumo','Bloqueio') returning id`,
      [ORG, conversation.id],
    );
    expect(await pedidos(conversation.id)).toHaveLength(0);

    await query("update agent_cases set status='resolved' where id=$1", [rows[0]?.id]);
    expect(await pedidos(conversation.id)).toHaveLength(0);
  });

  it("caso num número manual (sem destino padrão) não pede", async () => {
    await query(
      `update organizations set settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{routing,mode}',to_jsonb('manual'::text))
        where id=$1`,
      [ORG],
    );
    const conversation = await conversa();

    await query(
      `insert into agent_cases(organization_id,conversation_id,status,title,summary,blocker)
       values($1,$2,'awaiting_human','Caso','Resumo','Bloqueio')`,
      [ORG, conversation.id],
    );

    expect(await vivo(conversation.id), "caso em número manual pediu distribuição").toHaveLength(0);
  });
});

describe("a vaga liberada ao fechar a conversa pede distribuição (#5684)", () => {
  it("⭐ fechar uma conversa com dono cria UM pedido na conversa sem dono do mesmo número", async () => {
    const fechada = await conversa({ status: "claimed", dono: DONO });
    const esperando = await conversa();
    expect(await vivo(esperando.id)).toHaveLength(0);

    await query("update conversations set status='closed' where id=$1", [fechada.id]);

    const abertos = await vivo(esperando.id);
    expect(
      abertos,
      "fechar a conversa não pediu distribuição para quem espera: falta o gatilho trg_routing_vaga_liberada",
    ).toHaveLength(1);
    expect(abertos[0]?.payload).toMatchObject({ organization_id: ORG, conversation_id: esperando.id });
    // A conversa que fechou não pede para si mesma: o status dela é terminal.
    expect(await pedidos(fechada.id)).toHaveLength(0);
  });

  it("fechar de novo não gera pedido novo (a transição é o gatilho, não o UPDATE)", async () => {
    const fechada = await conversa({ status: "claimed", dono: DONO });
    const esperando = await conversa();
    await query("update conversations set status='closed' where id=$1", [fechada.id]);
    expect(await vivo(esperando.id)).toHaveLength(1);

    await query("update conversations set status='closed' where id=$1", [fechada.id]);

    expect(await pedidos(esperando.id)).toHaveLength(2); // o do INSERT (done) + o da vaga
  });

  it("⭐ fechar num número que não distribui sozinho não pede", async () => {
    await query(
      `update organizations set settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{routing,mode}',to_jsonb('manual'::text))
        where id=$1`,
      [ORG],
    );
    const fechada = await conversa({ status: "claimed", dono: DONO });
    const esperando = await conversa();

    await query("update conversations set status='closed' where id=$1", [fechada.id]);

    expect(await pedidos(esperando.id)).toHaveLength(1); // só o do INSERT, consumido
    expect(await vivo(esperando.id)).toHaveLength(0);
  });

  it("fechar uma conversa SEM dono não pede: ela não ocupava a vaga de ninguém", async () => {
    const semDono = await conversa();
    const esperando = await conversa();

    await query("update conversations set status='closed' where id=$1", [semDono.id]);

    expect(
      await vivo(esperando.id),
      "fechar conversa sem dono pediu distribuição: ela não libera vaga de atendente",
    ).toHaveLength(0);
  });

  it("fechar não acorda conversa com dono nem grupo", async () => {
    const fechada = await conversa({ status: "claimed", dono: DONO });
    const comDono = await conversa({ status: "claimed", dono: DONO });
    const grupo = await conversa({ grupo: true });

    await query("update conversations set status='closed' where id=$1", [fechada.id]);

    expect(await pedidos(comDono.id)).toHaveLength(0);
    expect(await pedidos(grupo.id)).toHaveLength(0);
  });

  it("o pedido da vaga não atravessa a organização", async () => {
    const deLa = await conversa({ org: OUTRA_ORG, sessao: SESSAO_DA_OUTRA, status: "claimed", dono: MEMBRO_DA_OUTRA_ORG });
    const fechada = await conversa({ status: "claimed", dono: DONO });

    await query("update conversations set status='closed' where id=$1", [fechada.id]);

    expect(await vivo(deLa.id, OUTRA_ORG)).toHaveLength(0);
  });
});
