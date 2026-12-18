/**
 * SÓ O TITULAR DESFAZ A RECUSA DO ATENDIMENTO AUTOMATIZADO, E O GESTO É UM ENVIO NOVO DO FORMULÁRIO
 * EM QUE ELE ACEITA (migration 9759).
 *
 * A regra (doc de decisão 539, opção A): a recusa é um ato do titular, e quem a desfaz é ele, respondendo
 * de novo à pergunta do formulário de captação. A equipe não tem porta para isso — nem a ficha do contato
 * (409 no PATCH), nem botão.
 *
 * O que este arquivo executa é a recusa gravada pela função REAL do formulário
 * (`fn_authorize_ai_form_capture`), o reconsentimento pela função nova
 * (`fn_reconsentir_atendimento_automatizado`), e a devolução ao agente
 * (`devolverAtendimentoAoAgente`), que é quem decide se a IA volta. A recusa é lida pela MESMA régua
 * da devolução e da automação (`recusouAtendimentoAutomatizado`).
 *
 * O que fica de fora de propósito: a trava de atendimento humano. O reconsentimento retira a recusa e
 * só; a conversa volta ao agente pela devolução de sempre (botão, encerramento, prazo), que agora deixa
 * passar. Por isso o caso principal termina com uma pessoa devolvendo.
 *
 * Controles: o envio que RECUSOU não desfaz a própria recusa (vale a hora do aceite ASSINADA no corpo,
 * `ai_service_consent_at`, e não a hora de chegada); envio sem aceitar, sem identidade estável (`external_id`), com outro telefone, sem
 * telefone (casado só por e-mail) ou de outra organização não desfaz; recusa sem hora utilizável falha
 * fechada; contato sem recusa não é escrito.
 *
 * Comando:
 *     pnpm test:db tests/invariants/titular-reconsente-pelo-formulario.test.ts
 */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import {
  RECUSA_DO_ATENDIMENTO_AUTOMATIZADO,
  preservarRecusaDoAtendimentoAutomatizado,
  recusouAtendimentoAutomatizado,
} from "@/lib/lgpd/recusa-registrada";
import type { Actor } from "@/lib/api/handlers/types";

const id = (n: number) => `97590001-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const OUTRA_ORG = id(2);
const CONTACT = id(3);
const SESSION = id(4);
const CONVERSATION = id(5);
const ATENDENTE = id(6);
const SOURCE = id(7);
const PIPELINE = id(8);
const STAGE = id(9);
/** O 1º envio (o que recusa) e o 2º (o novo), cada um com o card e a captação dele. */
const LEAD_1 = id(10);
const REQUEST_1 = id(11);
const LEAD_2 = id(12);
const REQUEST_2 = id(13);

const PESSOA: Actor = { type: "user", id: ATENDENTE, role: "manager" };
const ASSINATURA = "public.fn_reconsentir_atendimento_automatizado(uuid,uuid,uuid,uuid,uuid)";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

const TELEFONE = "+5511999999759";

/**
 * Um envio do titular. `recebidoEm` é a hora em que chegou; `aceiteEm` é a hora do aceite que o
 * formulário ASSINA no corpo (`ai_service_consent_at`); `telefone` é o que o envio trouxe
 * (`captured_phone`). Por padrão: aceite agora, com o telefone cadastrado do contato.
 */
async function envio(
  request: string,
  consente: boolean | null,
  { recebidoEm = "now()", aceiteEm = "now()" as string | null, telefone = TELEFONE as string | null } = {},
) {
  await pool.query(
    `update public.webhook_lead_captures
        set received_at = ${recebidoEm}, captured_phone = $3,
            fields = $2::jsonb || case when $4::boolean then jsonb_build_object('ai_service_consent_at', ${aceiteEm ?? "null"}) else '{}'::jsonb end
      where request_id = $1`,
    [
      request,
      JSON.stringify({
        ...(consente === null ? {} : { ai_service_consent: consente }),
        submission_status: "completed",
        ai_service_consent_version: "sintetico-v1",
      }),
      telefone,
      aceiteEm !== null,
    ],
  );
}

async function recusaPeloFormulario() {
  await envio(REQUEST_1, false, { recebidoEm: "now() - interval '1 minute'", aceiteEm: null });
  await pool.query(`select public.fn_authorize_ai_form_capture($1, $2, $3, $4, $5, 0)`, [
    ORG,
    SOURCE,
    LEAD_1,
    CONTACT,
    REQUEST_1,
  ]);
}

async function reconsente(request: string, lead: string, org = ORG): Promise<boolean> {
  const { rows } = await pool.query<{ ok: boolean }>(
    `select public.fn_reconsentir_atendimento_automatizado($1, $2, $3, $4, $5) as ok`,
    [org, SOURCE, lead, CONTACT, request],
  );
  return rows[0]!.ok;
}

async function contato() {
  const { rows } = await pool.query<{ consent: unknown; force_human: boolean; autorizado: boolean }>(
    `select consent, force_human, ai_authorized_at is not null as autorizado
       from public.contacts where organization_id = $1 and id = $2`,
    [ORG, CONTACT],
  );
  return rows[0]!;
}

function devolver() {
  return devolverAtendimentoAoAgente(
    { supabase: pgComoSupabase(pool), organizationId: ORG, actor: PESSOA, requestId: "req-reconsente" },
    { conversationId: CONVERSATION },
  );
}

beforeAll(async () => {
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
       values ($1, 'reconsente-a', 'Reconsente', 'Reconsente'), ($2, 'reconsente-b', 'Outra', 'Outra')
       on conflict do nothing`,
    [ORG, OUTRA_ORG],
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
       values ($1, $2, 'Cliente fictício', $3) on conflict do nothing`,
    [CONTACT, ORG, TELEFONE],
  );
  await pool.query(
    `insert into public.webhook_sources (id, organization_id, name, path_token, default_pipeline_id, default_stage_id,
                                         authorize_ai_on_capture, is_active, secret_encrypted)
       values ($1, $2, 'Sintético', 'reconsente-fonte', $3, $4, true, true, 'cifra-sintetica')
       on conflict do nothing`,
    [SOURCE, ORG, PIPELINE, STAGE],
  );
  for (const [lead, request, externo] of [
    [LEAD_1, REQUEST_1, "envio-sintetico-1"],
    [LEAD_2, REQUEST_2, "envio-sintetico-2"],
  ] as const) {
    await pool.query(
      `insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, source, source_metadata, contact_id, external_id)
         values ($1, $2, $3, $4, 'Sintético', 'webhook', jsonb_build_object('webhook_source_id', $5::text), $6, $7)
         on conflict do nothing`,
      [lead, ORG, PIPELINE, STAGE, SOURCE, CONTACT, externo],
    );
    await pool.query(
      `insert into public.webhook_lead_captures (organization_id, webhook_source_id, source_name, lead_id, contact_id, outcome, request_id, fields)
         select $1, $2, 'Sintético', $3, $4, 'criado', $5, '{}'::jsonb
          where not exists (select 1 from public.webhook_lead_captures where request_id = $5)`,
      [ORG, SOURCE, lead, CONTACT, request],
    );
  }
  await pool.query(
    `insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
       values ($1, $2, 'reconsente', '\\x00'::bytea) on conflict do nothing`,
    [SESSION, ORG],
  );
  await pool.query(
    `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
       values ($1, $2, $3, $4, 'pending') on conflict do nothing`,
    [CONVERSATION, ORG, CONTACT, SESSION],
  );
});

beforeEach(async () => {
  await pool.query(
    `update public.contacts set force_human = false, ai_authorized_at = null, ai_authorized_reason = null, consent = '{}'::jsonb,
            phone_number = $3
      where organization_id = $1 and id = $2`,
    [ORG, CONTACT, TELEFONE],
  );
  await pool.query(`update public.crm_leads set external_id = 'envio-sintetico-2' where id = $1`, [LEAD_2]);
  await pool.query(`update public.crm_leads set external_id = 'envio-sintetico-1' where id = $1`, [LEAD_1]);
  await pool.query(
    `update public.conversations
        set status = 'pending', assigned_to_user_id = null, assignee_kind = null,
            bot_silenced_until = 'infinity', last_handoff_at = null, last_handoff_reason = null,
            metadata = '{}'::jsonb
      where organization_id = $1 and id = $2`,
    [ORG, CONVERSATION],
  );
});

describe("só o titular desfaz a recusa do atendimento automatizado, por um envio novo do formulário", () => {
  it("recusou e, num envio novo, aceitou: a recusa sai, e a devolução volta a passar", async () => {
    await recusaPeloFormulario();
    // CONTROLE POSITIVO da entrada: a recusa foi gravada, e a devolução a respeita.
    expect(recusouAtendimentoAutomatizado((await contato()).consent)).toBe(true);
    expect(await devolver()).toEqual({ ok: false, erro: RECUSA_DO_ATENDIMENTO_AUTOMATIZADO });

    await envio(REQUEST_2, true);
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(true);

    const depois = await contato();
    expect(recusouAtendimentoAutomatizado(depois.consent)).toBe(false);
    expect(depois.consent).toMatchObject({
      automated_service: {
        granted: true,
        source: `formulario:${SOURCE}`,
        recusa_anterior: { source: `formulario:${SOURCE}` },
      },
    });
    // A trava de atendimento humano NÃO é solta aqui: quem devolve é a devolução de sempre.
    expect(depois.force_human).toBe(true);

    expect(await devolver()).toMatchObject({ ok: true });
    expect(await contato()).toMatchObject({ force_human: false, autorizado: true });
  });

  it.each([
    ["sem data ({ granted: false }, a da edição do contato)", { granted: false }],
    ["com data ilegível", { declined_at: "ontem", source: "sintetico" }],
    ["com data que não é texto", { declined_at: true }],
  ])("recusa %s: falha fechada, o envio não a desfaz", async (_nome, recusa) => {
    await pool.query(
      `update public.contacts set force_human = true, consent = jsonb_build_object('automated_service', $2::jsonb) where id = $1`,
      [CONTACT, JSON.stringify(recusa)],
    );
    const antes = await contato();
    await envio(REQUEST_2, true);
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it("o envio que RECUSOU não desfaz a própria recusa: a resposta mais nova vence", async () => {
    await recusaPeloFormulario();
    const antes = await contato();
    // O mesmo envio, agora dizendo sim, mas chegado ANTES da recusa (a ordem de processamento trocada).
    await envio(REQUEST_1, true, {
      recebidoEm: "now() - interval '1 minute'",
      aceiteEm: "now() - interval '1 minute'",
    });
    expect(await reconsente(REQUEST_1, LEAD_1)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it.each([
    ["recusando de novo", false],
    ["sem responder à pergunta", null],
  ])("envio novo %s não desfaz", async (_nome, consente) => {
    await recusaPeloFormulario();
    const antes = await contato();
    await envio(REQUEST_2, consente);
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it("envio novo sem identidade estável (sem external_id) não desfaz", async () => {
    await recusaPeloFormulario();
    const antes = await contato();
    await pool.query(`update public.crm_leads set external_id = null where id = $1`, [LEAD_2]);
    await envio(REQUEST_2, true);
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it("outra organização não desfaz", async () => {
    await recusaPeloFormulario();
    const antes = await contato();
    await envio(REQUEST_2, true);
    expect(await reconsente(REQUEST_2, LEAD_2, OUTRA_ORG)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it.each([
    ["traz outro telefone", { telefone: "+5511988887777" }],
    ["casou o contato só pelo e-mail (sem telefone)", { telefone: null }],
  ])("envio novo que %s não desfaz", async (_nome, opcoes) => {
    await recusaPeloFormulario();
    const antes = await contato();
    await envio(REQUEST_2, true, opcoes);
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it.each([
    ["sem a hora do aceite no corpo assinado", { aceiteEm: null }],
    ["com a hora do aceite ilegível", { aceiteEm: "'ontem'" }],
    ["com o aceite assinado ANTES da recusa", { aceiteEm: "now() - interval '2 minutes'" }],
    ["com o aceite assinado fora da janela", { aceiteEm: "now() - interval '1 day'" }],
    ["com o aceite assinado no futuro", { aceiteEm: "now() + interval '1 day'" }],
  ])("envio novo %s não desfaz", async (_nome, opcoes) => {
    await recusaPeloFormulario();
    const antes = await contato();
    await envio(REQUEST_2, true, opcoes);
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it("envio com external_id que já foi usado, e aceite assinado antes da recusa, não desfaz", async () => {
    await recusaPeloFormulario();
    const antes = await contato();
    await pool.query(`update public.crm_leads set external_id = 'envio-sintetico-1-anterior' where id = $1`, [LEAD_1]);
    await pool.query(`update public.crm_leads set external_id = 'envio-sintetico-1' where id = $1`, [LEAD_2]);
    await envio(REQUEST_2, true, { aceiteEm: "now() - interval '3 minutes'" });
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it("a recusa guarda o telefone que o contato tinha ao recusar", async () => {
    await recusaPeloFormulario();
    expect((await contato()).consent).toMatchObject({ automated_service: { declined_phone: TELEFONE } });
  });

  it("recusou SEM telefone na ficha; o telefone entrou depois: o envio com esse telefone não desfaz", async () => {
    await pool.query(`update public.contacts set phone_number = null where id = $1`, [CONTACT]);
    await recusaPeloFormulario();
    await pool.query(`update public.contacts set phone_number = $2 where id = $1`, [CONTACT, TELEFONE]);
    const antes = await contato();
    await envio(REQUEST_2, true);
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it("recusa só com e-mail → recusa de novo com telefone novo → aceite com esse telefone: a recusa permanece", async () => {
    await pool.query(`update public.contacts set phone_number = null where id = $1`, [CONTACT]);
    await recusaPeloFormulario();
    await pool.query(`update public.contacts set phone_number = $2 where id = $1`, [CONTACT, TELEFONE]);
    await recusaPeloFormulario();
    const antes = await contato();
    expect(antes.consent, "o telefone da primeira recusa (nenhum) não muda").toMatchObject({ automated_service: { declined_phone: null } });
    await envio(REQUEST_2, true);
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it("recusa sem o telefone gravado (as anteriores a esta versão): falha fechada", async () => {
    await recusaPeloFormulario();
    await pool.query(`update public.contacts set consent = consent #- '{automated_service,declined_phone}' where id = $1`, [CONTACT]);
    const antes = await contato();
    await envio(REQUEST_2, true);
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it("recusa antiga → aceite assinado → recusa NOVA pela ficha → entrega do envio: a recusa permanece", async () => {
    await recusaPeloFormulario();
    await pool.query(
      `update public.contacts
          set consent = jsonb_set(consent, '{automated_service,declined_at}', to_jsonb(now() - interval '4 minutes'))
        where id = $1`,
      [CONTACT],
    );
    // A recusa nova pela edição do contato passa pelo merge REAL do PATCH.
    const anterior = (await contato()).consent as Record<string, unknown>;
    const gravar = preservarRecusaDoAtendimentoAutomatizado(
      anterior,
      { ...anterior, automated_service: { granted: false } },
      TELEFONE,
    );
    await pool.query(`update public.contacts set consent = $2::jsonb where id = $1`, [CONTACT, JSON.stringify(gravar)]);
    const antes = await contato();
    // O aceite foi assinado ANTES da recusa nova e entregue depois dela.
    await envio(REQUEST_2, true, { aceiteEm: "now() - interval '2 minutes'" });
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it("controle do anterior — sem a recusa nova, o mesmo aceite assinado desfaz a recusa antiga", async () => {
    await recusaPeloFormulario();
    await pool.query(
      `update public.contacts
          set consent = jsonb_set(consent, '{automated_service,declined_at}', to_jsonb(now() - interval '4 minutes'))
        where id = $1`,
      [CONTACT],
    );
    await envio(REQUEST_2, true, { aceiteEm: "now() - interval '2 minutes'" });
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(true);
  });

  it("controle — sem recusa, o envio que aceita não escreve nada aqui", async () => {
    const antes = await contato();
    await envio(REQUEST_2, true);
    expect(await reconsente(REQUEST_2, LEAD_2)).toBe(false);
    expect(await contato()).toEqual(antes);
  });

  it("a equipe não tem a porta: a função não é alcançável por anon nem por sessão", async () => {
    const { rows } = await pool.query<{ anon: boolean; sessao: boolean; servidor: boolean }>(
      `select has_function_privilege('anon', $1, 'EXECUTE') as anon,
              has_function_privilege('authenticated', $1, 'EXECUTE') as sessao,
              has_function_privilege('service_role', $1, 'EXECUTE') as servidor`,
      [ASSINATURA],
    );
    expect(rows[0]).toEqual({ anon: false, sessao: false, servidor: true });
  });
});
