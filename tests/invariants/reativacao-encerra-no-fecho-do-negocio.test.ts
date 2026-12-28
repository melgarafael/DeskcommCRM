import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * #6716 — A PROPOSTA DE RETOMAR ENCERRA QUANDO O NEGÓCIO FECHA.
 *
 * O defeito: `crm_lead_reactivations` em `pending` só era encerrada pelo helper
 * `encerraPropostaDeReativacao` (#6713), e três caminhos fecham o negócio sem
 * passar por ele — o arrasto do quadro (`app/api/v1/leads/[id]/move/route.ts`),
 * o lote (`app/api/v1/leads/bulk/route.ts` + `fn_mover_leads_em_lote`) e o
 * `moveLeadHandler` (MCP, automação, IA). Nesses três a proposta continuava
 * `pending` até o prazo: botão de retomar no card fechado e, quando vencia,
 * uma linha `reactivation_expired` na timeline de um negócio já encerrado.
 *
 * O conserto é UM gatilho no banco (`trg_crm_leads_encerra_reativacao_no_fecho`,
 * migration 9777), que encerra as propostas `pending` da mesma organização e do
 * mesmo negócio quando o status vai de `open` para `won`/`lost`.
 *
 * ⚠️ `stage_id` TAMBÉM está na lista do `UPDATE OF`, e isso é medido aqui: os três
 * caminhos reais gravam SÓ `stage_id`; quem troca `status` para `won`/`lost` é o
 * gatilho `BEFORE UPDATE OF stage_id` (`trg_crm_lead_close_on_stage`). No Postgres,
 * um `AFTER UPDATE OF status` não dispara quando a coluna foi mudada por um gatilho
 * `BEFORE` — o `UPDATE OF` olha as colunas do comando. O caso "etapa de ganho" e o
 * caso "etapa de perda" abaixo são os que reprovam se alguém tirar `stage_id` da
 * lista pensando que `status` basta.
 *
 * Fixtures próprias (namespace 6716…), sem tocar no `GOV_ORG` compartilhado.
 */

const ORG_A = "67160000-0000-4000-8000-000000000001";
const ORG_B = "67160000-0000-4000-8000-000000000002";
const PIPE_A = "67160000-0000-4000-8000-000000000003";
const PIPE_B = "67160000-0000-4000-8000-000000000004";
const STAGE_ABERTO_A = "67160000-0000-4000-8000-000000000005";
const STAGE_GANHO_A = "67160000-0000-4000-8000-000000000006";
const STAGE_PERDIDO_A = "67160000-0000-4000-8000-000000000007";
const STAGE_ABERTO_B = "67160000-0000-4000-8000-000000000008";

const LEAD_WON = "67160000-0000-4000-8000-000000000010";
const LEAD_LOST = "67160000-0000-4000-8000-000000000011";
const LEAD_QUADRO = "67160000-0000-4000-8000-000000000012";
const LEAD_LOTE = "67160000-0000-4000-8000-000000000013";
const LEAD_ACEITA = "67160000-0000-4000-8000-000000000014";
const LEAD_DESCARTADA = "67160000-0000-4000-8000-000000000015";
const LEAD_REABRE = "67160000-0000-4000-8000-000000000016";
const LEAD_OUTRO = "67160000-0000-4000-8000-000000000017";
const LEAD_OUTRA_ORG = "67160000-0000-4000-8000-000000000018";

const P_WON = "67160000-0000-4000-8000-000000000021";
const P_LOST = "67160000-0000-4000-8000-000000000022";
const P_QUADRO = "67160000-0000-4000-8000-000000000023";
const P_LOTE = "67160000-0000-4000-8000-000000000024";
const P_ACEITA = "67160000-0000-4000-8000-000000000025";
const P_DESCARTADA = "67160000-0000-4000-8000-000000000026";
const P_REABRE = "67160000-0000-4000-8000-000000000027";
const P_OUTRO = "67160000-0000-4000-8000-000000000028";
const P_OUTRA_ORG = "67160000-0000-4000-8000-000000000029";

/** `status` e se `decided_at` está preenchido — a forma exata do critério. */
function proposta(id: string): string {
  return sql(
    `select status || '|' || (decided_at is not null)::text
       from public.crm_lead_reactivations where id = '${id}'`,
  );
}

function decididoEm(id: string): string {
  return sql(`select coalesce(decided_at::text, 'nulo') from public.crm_lead_reactivations where id = '${id}'`);
}

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG_A}', 'inv-6716-a', 'Inv 6716 A', 'Inv 6716 A'),
             ('${ORG_B}', 'inv-6716-b', 'Inv 6716 B', 'Inv 6716 B')
      on conflict do nothing;

    insert into public.crm_pipelines (id, organization_id, name, slug)
      values ('${PIPE_A}', '${ORG_A}', 'Inv 6716 A', 'inv-6716-a'),
             ('${PIPE_B}', '${ORG_B}', 'Inv 6716 B', 'inv-6716-b')
      on conflict do nothing;

    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position, is_won, is_lost)
      values
        ('${STAGE_ABERTO_A}', '${ORG_A}', '${PIPE_A}', 'Aberto', 'aberto', 1000, false, false),
        ('${STAGE_GANHO_A}', '${ORG_A}', '${PIPE_A}', 'Ganho', 'ganho', 2000, true, false),
        ('${STAGE_PERDIDO_A}', '${ORG_A}', '${PIPE_A}', 'Perdido', 'perdido', 3000, false, true),
        ('${STAGE_ABERTO_B}', '${ORG_B}', '${PIPE_B}', 'Aberto', 'aberto', 1000, false, false)
      on conflict do nothing;

    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title)
      values
        ('${LEAD_WON}', '${ORG_A}', '${PIPE_A}', '${STAGE_ABERTO_A}', 'Inv 6716 won direto'),
        ('${LEAD_LOST}', '${ORG_A}', '${PIPE_A}', '${STAGE_ABERTO_A}', 'Inv 6716 lost direto'),
        ('${LEAD_QUADRO}', '${ORG_A}', '${PIPE_A}', '${STAGE_ABERTO_A}', 'Inv 6716 fecha pela etapa de ganho'),
        ('${LEAD_LOTE}', '${ORG_A}', '${PIPE_A}', '${STAGE_ABERTO_A}', 'Inv 6716 fecha pela etapa de perda'),
        ('${LEAD_ACEITA}', '${ORG_A}', '${PIPE_A}', '${STAGE_ABERTO_A}', 'Inv 6716 proposta aceita'),
        ('${LEAD_DESCARTADA}', '${ORG_A}', '${PIPE_A}', '${STAGE_ABERTO_A}', 'Inv 6716 proposta descartada'),
        ('${LEAD_REABRE}', '${ORG_A}', '${PIPE_A}', '${STAGE_ABERTO_A}', 'Inv 6716 reabre'),
        ('${LEAD_OUTRO}', '${ORG_A}', '${PIPE_A}', '${STAGE_ABERTO_A}', 'Inv 6716 outro negócio'),
        ('${LEAD_OUTRA_ORG}', '${ORG_B}', '${PIPE_B}', '${STAGE_ABERTO_B}', 'Inv 6716 outra organização')
      on conflict do nothing;

    insert into public.crm_lead_reactivations
      (id, lead_id, organization_id, status, expires_at, decided_at)
      values
        ('${P_WON}', '${LEAD_WON}', '${ORG_A}', 'pending', now() + interval '1 day', null),
        ('${P_LOST}', '${LEAD_LOST}', '${ORG_A}', 'pending', now() + interval '1 day', null),
        ('${P_QUADRO}', '${LEAD_QUADRO}', '${ORG_A}', 'pending', now() + interval '1 day', null),
        ('${P_LOTE}', '${LEAD_LOTE}', '${ORG_A}', 'pending', now() + interval '1 day', null),
        ('${P_ACEITA}', '${LEAD_ACEITA}', '${ORG_A}', 'accepted',
          now() + interval '1 day', '2026-12-01 12:00:00+00'),
        ('${P_DESCARTADA}', '${LEAD_DESCARTADA}', '${ORG_A}', 'dismissed',
          now() + interval '1 day', '2026-12-02 12:00:00+00'),
        ('${P_REABRE}', '${LEAD_REABRE}', '${ORG_A}', 'pending', now() + interval '1 day', null),
        ('${P_OUTRO}', '${LEAD_OUTRO}', '${ORG_A}', 'pending', now() + interval '1 day', null),
        ('${P_OUTRA_ORG}', '${LEAD_OUTRA_ORG}', '${ORG_B}', 'pending', now() + interval '1 day', null)
      on conflict do nothing;
  `);
});

describe("#6716 · proposta de retomar encerra no fecho do negócio", () => {
  it("o gatilho e a função estão no banco, com EXECUTE fechado para anon/authenticated", () => {
    expect(
      sql(`select count(*)
             from pg_trigger t
             join pg_class c on c.oid = t.tgrelid
             join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public'
              and c.relname = 'crm_leads'
              and t.tgname = 'trg_crm_leads_encerra_reativacao_no_fecho'
              and not t.tgisinternal`),
    ).toBe("1");

    const definicao = sql(
      `select pg_get_triggerdef(t.oid)
         from pg_trigger t
         join pg_class c on c.oid = t.tgrelid
        where c.relname = 'crm_leads'
          and t.tgname = 'trg_crm_leads_encerra_reativacao_no_fecho'`,
    ).toLowerCase();
    expect(definicao).toContain("after update of status, stage_id on public.crm_leads");
    expect(definicao).toContain("old.status = 'open'");
    expect(definicao).toContain("'won'");
    expect(definicao).toContain("'lost'");

    expect(
      sql(
        `select has_function_privilege(
                  'anon',
                  'public.fn_encerra_reativacao_no_fecho_do_negocio()',
                  'EXECUTE')`,
      ),
    ).toBe("f");
    expect(
      sql(
        `select has_function_privilege(
                  'authenticated',
                  'public.fn_encerra_reativacao_no_fecho_do_negocio()',
                  'EXECUTE')`,
      ),
    ).toBe("f");
    expect(
      sql(
        `select prosecdef
           from pg_proc
          where oid = 'public.fn_encerra_reativacao_no_fecho_do_negocio()'::regprocedure`,
      ),
    ).toBe("t");
  });

  it("fechar por UPDATE direto para 'won' encerra a proposta pending com decided_at", () => {
    sql(`update public.crm_leads
            set status = 'won', closed_at = now()
          where id = '${LEAD_WON}'`);
    expect(proposta(P_WON)).toBe("expired|true");
  });

  it("fechar por UPDATE direto para 'lost' encerra a proposta pending com decided_at", () => {
    sql(`update public.crm_leads
            set status = 'lost', lost_reason = 'price', closed_at = now()
          where id = '${LEAD_LOST}'`);
    expect(proposta(P_LOST)).toBe("expired|true");
  });

  it("arrastar/mover para a ETAPA de ganho (o status vem do gatilho BEFORE) encerra a proposta", () => {
    // É o caminho do quadro, do lote e do moveLeadHandler: a rota grava só
    // `stage_id`; `trg_crm_lead_close_on_stage` (BEFORE UPDATE OF stage_id)
    // troca `status` para 'won'. Só funciona com `stage_id` no UPDATE OF.
    sql(`update public.crm_leads
            set stage_id = '${STAGE_GANHO_A}', position_in_stage = 2000
          where id = '${LEAD_QUADRO}'`);
    expect(sql(`select status from public.crm_leads where id = '${LEAD_QUADRO}'`)).toBe("won");
    expect(proposta(P_QUADRO)).toBe("expired|true");
  });

  it("mover para a ETAPA de perda (o status vem do gatilho BEFORE) encerra a proposta", () => {
    sql(`update public.crm_leads
            set stage_id = '${STAGE_PERDIDO_A}', lost_reason = 'price'
          where id = '${LEAD_LOTE}'`);
    expect(sql(`select status from public.crm_leads where id = '${LEAD_LOTE}'`)).toBe("lost");
    expect(proposta(P_LOTE)).toBe("expired|true");
  });

  it("proposta de outro negócio da mesma organização não muda", () => {
    // Fechamos 4 negócios da ORG_A nos casos acima; o vizinho segue pending.
    expect(proposta(P_OUTRO)).toBe("pending|false");
    expect(sql(`select status from public.crm_leads where id = '${LEAD_OUTRO}'`)).toBe("open");
  });

  it("proposta de outra organização não muda", () => {
    expect(proposta(P_OUTRA_ORG)).toBe("pending|false");
    expect(sql(`select status from public.crm_leads where id = '${LEAD_OUTRA_ORG}'`)).toBe("open");
  });

  it("proposta já 'accepted' não muda quando o negócio fecha", () => {
    const antes = decididoEm(P_ACEITA);
    sql(`update public.crm_leads
            set status = 'won', closed_at = now()
          where id = '${LEAD_ACEITA}'`);
    expect(proposta(P_ACEITA)).toBe("accepted|true");
    expect(decididoEm(P_ACEITA)).toBe(antes);
  });

  it("proposta já 'dismissed' não muda quando o negócio fecha", () => {
    const antes = decididoEm(P_DESCARTADA);
    sql(`update public.crm_leads
            set status = 'lost', lost_reason = 'price', closed_at = now()
          where id = '${LEAD_DESCARTADA}'`);
    expect(proposta(P_DESCARTADA)).toBe("dismissed|true");
    expect(decididoEm(P_DESCARTADA)).toBe(antes);
  });

  it("reabrir o negócio não ressuscita a proposta encerrada", () => {
    sql(`update public.crm_leads
            set status = 'won', closed_at = now()
          where id = '${LEAD_REABRE}'`);
    expect(proposta(P_REABRE)).toBe("expired|true");
    const decididoNoFecho = decididoEm(P_REABRE);

    sql(`update public.crm_leads
            set status = 'open', closed_at = null
          where id = '${LEAD_REABRE}'`);
    expect(sql(`select status from public.crm_leads where id = '${LEAD_REABRE}'`)).toBe("open");
    expect(proposta(P_REABRE)).toBe("expired|true");
    expect(decididoEm(P_REABRE)).toBe(decididoNoFecho);
  });
});
