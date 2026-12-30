/**
 * A DEVOLUÇÃO AO AGENTE RESPEITA A RECUSA DO ATENDIMENTO AUTOMATIZADO.
 *
 * A regra: o contato cujo titular recusou o atendimento automatizado não é
 * devolvido ao agente pela devolução (botão, encerramento, comando, ferramenta
 * e devolução por prazo); a conversa continua com a equipe.
 *
 * O que este arquivo mede que o unitário (`tests/unit/escalacao-retomada.test.ts`)
 * não mede: a recusa é gravada pela função REAL do formulário de captação
 * (`fn_authorize_ai_form_capture`, do `baseline.sql`), e a devolução lê o que
 * ela gravou. Um dublê com o formato imaginado passaria mesmo que o banco
 * gravasse outro.
 *
 * O controle (mesmo contato, sem recusa → devolvido) existe para que uma
 * devolução que recusasse SEMPRE não deixasse este arquivo verde.
 */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import { RECUSA_DO_ATENDIMENTO_AUTOMATIZADO } from "@/lib/lgpd/recusa-registrada";
import type { Actor } from "@/lib/api/handlers/types";

const id = (n: number) => `64630001-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const CONTACT = id(2);
const SESSION = id(3);
const CONVERSATION = id(4);
const ATENDENTE = id(5);
const SOURCE = id(6);
const PIPELINE = id(7);
const STAGE = id(8);
const LEAD = id(9);
const REQUEST = id(10);

const PESSOA: Actor = { type: "user", id: ATENDENTE, role: "manager" };
const SISTEMA: Actor = { type: "webhook_source", id: "cron:handoff-devolucao" };

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

/** O envio do formulário com a resposta do titular à pergunta do atendimento por IA. */
async function titularResponde(consente: boolean) {
  await pool.query(
    `update public.webhook_lead_captures set received_at = now(), fields = $2::jsonb where request_id = $1`,
    [
      REQUEST,
      JSON.stringify({
        ai_service_consent: consente,
        submission_status: "completed",
        ai_service_consent_version: "sintetico-v1",
      }),
    ],
  );
  await pool.query(`select public.fn_authorize_ai_form_capture($1, $2, $3, $4, $5, 0)`, [
    ORG,
    SOURCE,
    LEAD,
    CONTACT,
    REQUEST,
  ]);
}

async function estado() {
  const { rows } = await pool.query<{
    force_human: boolean;
    autorizado: boolean;
    silenciada: boolean;
    retomada_em: string | null;
    assignee_kind: string | null;
  }>(
    `select c.force_human, c.ai_authorized_at is not null as autorizado,
            conv.bot_silenced_until is not null as silenciada,
            conv.metadata -> 'ia_retomada' ->> 'em' as retomada_em, conv.assignee_kind
       from public.contacts c join public.conversations conv on conv.contact_id = c.id
      where c.organization_id = $1 and c.id = $2`,
    [ORG, CONTACT],
  );
  return rows[0]!;
}

const CHAMADORES: Array<[string, Actor, Omit<Parameters<typeof devolverAtendimentoAoAgente>[1], "conversationId">]> = [
  ["uma pessoa devolve", PESSOA, {}],
  [
    "o prazo de devolução vence",
    SISTEMA,
    {
      origem: { automatica: { minutos: 60 } },
      expectedAssignee: null,
      semSinalHumanoDesde: new Date(Date.now() + 60_000).toISOString(),
    },
  ],
];

function devolver(actor: Actor, entrada: (typeof CHAMADORES)[number][2]) {
  return devolverAtendimentoAoAgente(
    { supabase: pgComoSupabase(pool), organizationId: ORG, actor, requestId: "req-recusa" },
    { conversationId: CONVERSATION, ...entrada },
  );
}

beforeAll(async () => {
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
       values ($1, 'devolucao-recusa', 'Recusa', 'Recusa') on conflict do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into public.crm_pipelines (id, organization_id, name, slug) values ($1, $2, 'Sintético', 'sintetico')
       on conflict do nothing`,
    [PIPELINE, ORG],
  );
  await pool.query(
    `insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
       values ($1, $2, $3, 'Sintético', 'sintetico', 0) on conflict do nothing`,
    [STAGE, ORG, PIPELINE],
  );
  await pool.query(
    `insert into public.contacts (id, organization_id, name, phone_number)
       values ($1, $2, 'Cliente fictício', '+5511999990463') on conflict do nothing`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into public.webhook_sources (id, organization_id, name, path_token, default_pipeline_id, default_stage_id,
                                         authorize_ai_on_capture, is_active, secret_encrypted)
       values ($1, $2, 'Sintético', 'devolucao-recusa-fonte', $3, $4, true, true, 'cifra-sintetica')
       on conflict do nothing`,
    [SOURCE, ORG, PIPELINE, STAGE],
  );
  await pool.query(
    `insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, source, source_metadata, contact_id, external_id)
       values ($1, $2, $3, $4, 'Sintético', 'webhook', jsonb_build_object('webhook_source_id', $5::text), $6, 'envio-sintetico-1')
       on conflict do nothing`,
    [LEAD, ORG, PIPELINE, STAGE, SOURCE, CONTACT],
  );
  await pool.query(
    `insert into public.webhook_lead_captures (organization_id, webhook_source_id, source_name, lead_id, contact_id, outcome, request_id, fields)
       select $1, $2, 'Sintético', $3, $4, 'criado', $5, '{}'::jsonb
        where not exists (select 1 from public.webhook_lead_captures where request_id = $5)`,
    [ORG, SOURCE, LEAD, CONTACT, REQUEST],
  );
  await pool.query(
    `insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
       values ($1, $2, 'devolucao-recusa', '\\x00'::bytea) on conflict do nothing`,
    [SESSION, ORG],
  );
  await pool.query(
    `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
       values ($1, $2, $3, $4, 'pending') on conflict do nothing`,
    [CONVERSATION, ORG, CONTACT, SESSION],
  );
});

beforeEach(async () => {
  // Contato em atendimento humano, sem resposta nenhuma à pergunta do formulário. A recusa de
  // um caso anterior só sai pela chave da confirmação do titular (9844), ligada só nesta escrita.
  await pool.query(
    `with chave as (select set_config('deskcomm.reconsentimento_do_titular', 'on', true))
     update public.contacts set force_human = true, ai_authorized_at = null, ai_authorized_reason = null, consent = '{}'::jsonb
      where organization_id = $1 and id = $2 and exists (select 1 from chave)`,
    [ORG, CONTACT],
  );
  await pool.query(
    `update public.conversations
        set status = 'pending', assigned_to_user_id = null, assignee_kind = null,
            bot_silenced_until = 'infinity', last_handoff_at = null, last_handoff_reason = null,
            metadata = '{}'::jsonb
      where organization_id = $1 and id = $2`,
    [ORG, CONVERSATION],
  );
});

describe("a devolução ao agente respeita a recusa do atendimento automatizado", () => {
  it.each(CHAMADORES)("o titular recusou e %s: o contato segue com a equipe", async (_nome, actor, entrada) => {
    await titularResponde(false);
    // CONTROLE POSITIVO da entrada: a recusa foi gravada pela função do formulário.
    const antes = await estado();
    expect(antes).toMatchObject({ force_human: true, autorizado: false, silenciada: true, retomada_em: null });

    const res = await devolver(actor, entrada);

    expect(res).toEqual({ ok: false, erro: RECUSA_DO_ATENDIMENTO_AUTOMATIZADO });
    expect(await estado()).toEqual(antes);
  });

  it.each(CHAMADORES)("controle — sem recusa e %s: o contato é devolvido", async (_nome, actor, entrada) => {
    const res = await devolver(actor, entrada);

    expect(res).toMatchObject({ ok: true });
    expect(await estado()).toMatchObject({ force_human: false, autorizado: true, silenciada: false, assignee_kind: "ai" });
  });
});
