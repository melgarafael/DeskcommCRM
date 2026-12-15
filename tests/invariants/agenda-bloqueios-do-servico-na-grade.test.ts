import { describe, expect, it } from "vitest";

import { seedGov, sql } from "./gov-helpers";

/**
 * A GRADE E O MOTOR LEEM O MESMO BLOQUEIO — e leem da MESMA função (migration 9704).
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * `calendar_service_blocks` (serviço e recurso) e `calendar_service_calendar_sources`
 * (as "Agendas que bloqueiam este serviço") travam UM serviço sem fechar o dia do
 * profissional. O motor — `fn_calendar_service_check`, chamado pela prévia, pela
 * IA e pela gravação — respeita os três. A grade da Agenda não lia nenhum: o dia
 * do aparelho locado aparecia livre e a equipe só descobria ao tentar marcar.
 *
 * ─── Por que esta cerca é de BANCO, e não de componente ────────────────────
 *
 * Porque o risco real não é o desenho: é a grade passar a ter a PRÓPRIA cópia da
 * regra. Ela existe uma vez — `fn_calendar_service_busy_ranges` — e o
 * `fn_calendar_service_google_state` passou a perguntar a ela. Um teste de
 * componente não vê isso; este vê o que o banco responde.
 *
 * O que fica preso aqui:
 *   1. os três tipos de bloqueio aparecem, com nome e motivo, e nada mais;
 *   2. `transparent` e `cancelled` do Google continuam NÃO ocupando — a mesma
 *      decisão da coleta do motor (`opaque` ocupa);
 *   3. o motor e a grade CONCORDAM: o horário que a grade desenha bloqueado é o
 *      mesmo que `fn_calendar_service_check` recusa como `blocked`;
 *   4. quem não é da organização não lê (42501).
 */

const ORG = "cccccccc-0000-4000-8000-000000000001"; // GOV_ORG, semeada por seedGov
const DONO = "cccccccc-1111-4000-8000-000000000002"; // GOV_AGENT_A
const VIEWER = "cccccccc-1111-4000-8000-000000000001"; // GOV_VIEWER
const FORASTEIRO = "cccccccc-9999-4000-8000-000000000001";

const CONEXAO = "dddddddd-0000-4000-8000-000000000001";
const AGENDA_LASER = "dddddddd-0000-4000-8000-000000000002";
const TIPO_LASER = "dddddddd-1111-4000-8000-000000000001";
const APARELHO = "dddddddd-2222-4000-8000-000000000001";
const BLOQUEIO_SERVICO = "dddddddd-3333-4000-8000-000000000001";
const BLOQUEIO_APARELHO = "dddddddd-3333-4000-8000-000000000002";

/** A janela da grade: uma semana em volta dos três dias bloqueados. */
const DE = "2026-12-14T00:00:00Z";
const ATE = "2026-12-21T00:00:00Z";

/**
 * Um aparelho locado no dia 18 (evento do Google, `opaque`), bloqueio de SERVIÇO
 * no dia 19 e bloqueio de RECURSO no dia 20. Dois eventos que NÃO ocupam ficam
 * na mesma agenda: um `transparent` e um `cancelled`.
 */
function semear(): void {
  seedGov();
  sql(`
    insert into auth.users (id, email) values ('${FORASTEIRO}', 'forasteiro-5852@invariant.test') on conflict do nothing;

    insert into public.calendar_connections (id, organization_id, user_id, provider, account_email, status, last_sync_at)
      values ('${CONEXAO}', '${ORG}', '${DONO}', 'google_calendar', 'dona-5852@invariant.test', 'healthy', now())
      on conflict do nothing;

    insert into public.calendar_connection_calendars (id, organization_id, connection_id, external_calendar_id, name,
        counts_for_conflicts, is_destination, available, access_role, sync_coverage, last_sync_at)
      values ('${AGENDA_LASER}', '${ORG}', '${CONEXAO}', 'laser@group.calendar.google.com', 'Aparelhos locados',
        false, false, true, 'owner',
        jsonb_build_object('window_start','2026-11-01T00:00:00Z','window_end','2027-02-01T00:00:00Z'), now())
      on conflict do nothing;

    insert into public.calendar_event_types (id, organization_id, name, slug, duration_minutes, minimum_notice_minutes,
        booking_window_days, service_enabled, booking_mode, service_timezone, buffer_before_minutes, buffer_after_minutes)
      values ('${TIPO_LASER}', '${ORG}', 'Laser CO2', 'laser-co2-5852', 60, 0, 3650, true, 'individual', 'UTC', 0, 0)
      on conflict do nothing;

    -- A agenda do aparelho está em "Agendas que bloqueiam este serviço".
    insert into public.calendar_service_calendar_sources (organization_id, event_type_id, calendar_id)
      values ('${ORG}', '${TIPO_LASER}', '${AGENDA_LASER}') on conflict do nothing;

    -- Programa o serviço nos dois dias que o motor vai conferir (UTC, ao meio-dia).
    -- ON CONFLICT (id): a tabela não tem chave natural, e semear() roda em cada
    -- caso — sem o id fixo a segunda chamada duplicaria a regra e o motor
    -- responderia schedule_ambiguous em vez de blocked.
    insert into public.calendar_service_schedule (id, organization_id, event_type_id, on_date, timing_kind, start_minute, end_minute, duration_minutes)
      values ('dddddddd-4444-4000-8000-000000000001', '${ORG}', '${TIPO_LASER}', '2026-12-18', 'fixed', 840, 900, 60),
             ('dddddddd-4444-4000-8000-000000000002', '${ORG}', '${TIPO_LASER}', '2026-12-19', 'fixed', 600, 660, 60)
      on conflict (id) do nothing;

    insert into public.calendar_external_events (organization_id, connection_id, external_calendar_id, external_event_id,
        title, starts_at, ends_at, status, transparency)
      values
        -- Ocupa: o aparelho saiu para outro consultório.
        ('${ORG}', '${CONEXAO}', 'laser@group.calendar.google.com', 'ev-locado', 'Locado', '2026-12-18T12:00:00Z', '2026-12-18T20:00:00Z', 'confirmed', 'opaque'),
        -- Livre no Google: existe e NÃO ocupa.
        ('${ORG}', '${CONEXAO}', 'laser@group.calendar.google.com', 'ev-livre', 'Reserva provisoria', '2026-12-18T12:00:00Z', '2026-12-18T20:00:00Z', 'confirmed', 'transparent'),
        -- Cancelado: não aconteceu.
        ('${ORG}', '${CONEXAO}', 'laser@group.calendar.google.com', 'ev-cancelado', 'Cancelado', '2026-12-18T12:00:00Z', '2026-12-18T20:00:00Z', 'cancelled', 'opaque')
      on conflict do nothing;

    insert into public.calendar_resources (id, organization_id, name, capacity)
      values ('${APARELHO}', '${ORG}', 'Laser CO2 portatil', 1) on conflict do nothing;

    insert into public.calendar_service_blocks (id, organization_id, scope_kind, event_type_id, owner_user_id, resource_id,
        starts_at, ends_at, reason, operation_key)
      values
        ('${BLOQUEIO_SERVICO}', '${ORG}', 'service', '${TIPO_LASER}', null, null,
          '2026-12-19T10:00:00Z', '2026-12-19T11:00:00Z', 'Manutencao do laser', gen_random_uuid()),
        ('${BLOQUEIO_APARELHO}', '${ORG}', 'resource', null, null, '${APARELHO}',
          '2026-12-20T10:00:00Z', '2026-12-20T22:00:00Z', 'Locado para outro consultorio', gen_random_uuid())
      on conflict do nothing;
  `);
}

/** As linhas da grade, já em texto estável: `tipo|nome|motivo|fonte|comeca`. */
function linhasDaGrade(): string[] {
  // Como VIEWER, que é quem abre a Agenda: a leitura é a mesma para todo membro.
  const bruto = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${VIEWER}"}', false);
    select coalesce(jsonb_agg(x order by x->>'comeca', x->>'id'), '[]'::jsonb)::text
      from jsonb_array_elements(public.fn_agenda_bloqueios_do_servico('${ORG}', '${DE}', '${ATE}')) x;
  `);
  const ultima =
    bruto
      .split("\n")
      .filter((l) => l.trim() !== "")
      .at(-1) ?? "[]";
  const itens = JSON.parse(ultima) as Array<Record<string, unknown>>;
  return itens.map((x) => `${x.tipo}|${x.nome}|${x.motivo ?? ""}|${x.fonte ?? ""}|${x.comeca}`);
}

describe("#5852 — o que já trava o serviço aparece na leitura da grade", () => {
  it("os três tipos aparecem, com nome, motivo e a agenda que fechou", () => {
    semear();
    const linhas = linhasDaGrade();

    expect(linhas).toEqual([
      "agenda|Laser CO2||Aparelhos locados|2026-12-18T12:00:00+00:00",
      "servico|Laser CO2|Manutencao do laser||2026-12-19T10:00:00+00:00",
      "recurso|Laser CO2 portatil|Locado para outro consultorio||2026-12-20T10:00:00+00:00",
    ]);
  });

  it("`transparent` e `cancelled` do Google NÃO ocupam — a mesma coleta do motor", () => {
    // Se os três eventos do dia 18 virassem faixa, a grade diria três vezes a
    // mesma coisa e passaria a mostrar como bloqueado o que a pessoa marcou livre.
    const doDia18 = linhasDaGrade().filter((l) => l.includes("2026-12-18"));
    expect(doDia18).toHaveLength(1);
    expect(doDia18[0]).toContain("agenda|");
  });

  it("fora da janela pedida, nada é devolvido", () => {
    const bruto = sql(
      `select coalesce(jsonb_array_length(public.fn_agenda_bloqueios_do_servico('${ORG}', '2027-03-01T00:00:00Z', '2027-03-08T00:00:00Z')), 0);`,
    )
      .trim()
      .split("\n")
      .at(-1);
    expect(bruto).toBe("0");
  });
});

describe("#5852 — a grade e o motor concordam sobre o MESMO horário", () => {
  it("o dia do bloqueio de serviço é `blocked` para o motor — e a grade o desenha", () => {
    semear();
    const motivo = sql(`
      select public.fn_calendar_service_check(
        '${ORG}', '${TIPO_LASER}', '2026-12-19T10:00:00Z', null, null, '2026-12-01T00:00:00Z'
      )->>'reason';
    `)
      .trim()
      .split("\n")
      .at(-1);
    expect(motivo).toBe("blocked");
    expect(
      linhasDaGrade().some(
        (l) => l.startsWith("servico|Laser CO2|") && l.includes("2026-12-19T10:00"),
      ),
    ).toBe(true);
  });

  it("o dia do aparelho locado (agenda externa) é `blocked` para o motor — e a grade o desenha", () => {
    semear();
    const motivo = sql(`
      select public.fn_calendar_service_check(
        '${ORG}', '${TIPO_LASER}', '2026-12-18T14:00:00Z', null, null, '2026-12-01T00:00:00Z'
      )->>'reason';
    `)
      .trim()
      .split("\n")
      .at(-1);
    expect(motivo).toBe("blocked");
    expect(
      linhasDaGrade().some(
        (l) => l.startsWith("agenda|Laser CO2|") && l.includes("2026-12-18T12:00"),
      ),
    ).toBe(true);
  });

  it("o `busy` do motor sai da MESMA função que a grade lê", () => {
    semear();
    const bruto = sql(`
      select (public.fn_calendar_service_google_state('${ORG}','${TIPO_LASER}',null,'2026-12-18T12:00:00Z','2026-12-18T20:00:00Z')->>'busy')
          || '|' ||
             (public.fn_calendar_service_google_state('${ORG}','${TIPO_LASER}',null,'2026-12-21T12:00:00Z','2026-12-21T13:00:00Z')->>'busy') || '|' ||
             (select count(*) from public.fn_calendar_service_busy_ranges('${ORG}','${TIPO_LASER}',null,'2026-12-18T12:00:00Z','2026-12-18T20:00:00Z') where fonte='service');
    `)
      .trim()
      .split("\n")
      .at(-1);
    expect(bruto).toBe("true|false|1");
  });
});

describe("#5852 — quem não é da organização não lê", () => {
  it("membro de fora recebe 42501, e nunca uma lista vazia que pareça 'nada bloqueado'", () => {
    semear();
    let erro = "";
    try {
      sql(`
        set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${FORASTEIRO}"}', false);
        select public.fn_agenda_bloqueios_do_servico('${ORG}', '${DE}', '${ATE}');
      `);
    } catch (e) {
      erro = (e as { stderr?: string }).stderr ?? String(e);
    }
    expect(erro).toContain("service_forbidden");
  });
});
