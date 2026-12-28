import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql, writeCountAs } from "./gov-helpers";

/**
 * #6431 — o negócio do funil segue o setor do DONO no modo `own_and_sector`.
 *
 * Até aqui `visibility_mode = 'own_and_sector'` só valia para CONVERSAS: a
 * leitura de `crm_leads` (e das quatro filhas) usava `fn_lead_scope()`, que só
 * conhecia `org_wide_read` e `sees_unassigned`, e a escrita usava
 * `fn_can_view_lead()`, cujo `else` devolvia false. Resultado: o atendente de
 * uma loja não via o negócio do colega do mesmo setor.
 *
 * A régua nova é a do dono: o papel restrito (`agent`/`ai_operator`) vê o
 * negócio cujo `owner_user_id` está num setor em comum com o dele
 * (`attendant_sector_members`), inclusive o do colega; os outros setores
 * continuam fora, negócio sem dono fica como hoje (só gestor/admin), e os
 * modos `own`/`own_and_unassigned`/`all` não mudam. A leitura e a escrita
 * passam pela MESMA régua — o vendedor mexe no negócio do colega da própria
 * loja, mas não no de outra loja.
 *
 * Namespace 6431. As leituras são feitas como `authenticated`, com o JWT
 * simulado por `request.jwt.claims`, como o PostgREST faz.
 */

const ORG = "64314310-0000-4000-8000-000000000001";

const ANA = "64314310-1111-4000-8000-000000000001"; // agent, Loja A
const BIA = "64314310-1111-4000-8000-000000000002"; // agent, Loja A (colega da Ana)
const CAIO = "64314310-1111-4000-8000-000000000003"; // agent, Loja B
const SOLO = "64314310-1111-4000-8000-000000000004"; // agent sem setor
const GERENTE = "64314310-1111-4000-8000-000000000005"; // manager

const LOJA_A = "64314310-5ec0-4000-8000-000000000001";
const LOJA_B = "64314310-5ec0-4000-8000-000000000002";

const L_A = "64314310-a000-4000-8000-000000000001"; // da Ana (Loja A)
const L_BIA = "64314310-a000-4000-8000-000000000002"; // da Bia (Loja A)
const L_B = "64314310-a000-4000-8000-000000000003"; // do Caio (Loja B)
const L_SEM = "64314310-a000-4000-8000-000000000004"; // sem dono
const L_SOLO = "64314310-a000-4000-8000-000000000005"; // dono sem setor

const TODOS = [L_A, L_BIA, L_B, L_SEM, L_SOLO];

function visiveis(usuario: string): string[] {
  const saida = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${usuario}"}', false);
    select coalesce(string_agg(id::text, ',' order by id), 'vazio')
      from public.crm_leads
     where organization_id = '${ORG}';
  `);
  const linha = lastLine(saida);
  return linha === "vazio" ? [] : linha.split(",");
}

function filhosVisiveis(usuario: string, tabela: string): string[] {
  const saida = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${usuario}"}', false);
    select coalesce(string_agg(lead_id::text, ',' order by lead_id), 'vazio')
      from public.${tabela}
     where organization_id = '${ORG}';
  `);
  const linha = lastLine(saida);
  return linha === "vazio" ? [] : linha.split(",");
}

/** A régua avulsa usada pela ESCRITA (fn_can_view_lead), com os claims do ator. */
function podeVer(usuario: string, dono: string | null): boolean {
  const donoLiteral = dono === null ? "null::uuid" : `'${dono}'::uuid`;
  return (
    lastLine(
      sql(`
        select set_config('request.jwt.claims', '{"sub":"${usuario}"}', false);
        select public.fn_can_view_lead('${ORG}', ${donoLiteral});
      `),
    ) === "t"
  );
}

beforeAll(() => {
  sql(`
    select public.fn_cadencias_provisionar();

    insert into auth.users (id, email) values
      ('${ANA}', 'ana@6431.test'),
      ('${BIA}', 'bia@6431.test'),
      ('${CAIO}', 'caio@6431.test'),
      ('${SOLO}', 'solo@6431.test'),
      ('${GERENTE}', 'gerente@6431.test')
    on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name, settings) values
      ('${ORG}', 'setor-6431', 'Loja 6431', 'Loja 6431', '{"visibility_mode":"own_and_sector"}'::jsonb)
    on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ANA}', '${ORG}', 'agent', now()),
      ('${BIA}', '${ORG}', 'agent', now()),
      ('${CAIO}', '${ORG}', 'agent', now()),
      ('${SOLO}', '${ORG}', 'agent', now()),
      ('${GERENTE}', '${ORG}', 'manager', now())
    on conflict do nothing;

    insert into public.attendant_sectors (id, organization_id, name) values
      ('${LOJA_A}', '${ORG}', 'Vendas — Loja A'),
      ('${LOJA_B}', '${ORG}', 'Vendas — Loja B')
    on conflict (id) do nothing;

    insert into public.attendant_sector_members (organization_id, user_id, sector_id) values
      ('${ORG}', '${ANA}', '${LOJA_A}'),
      ('${ORG}', '${BIA}', '${LOJA_A}'),
      ('${ORG}', '${CAIO}', '${LOJA_B}')
    on conflict do nothing;

    insert into public.crm_pipelines (id, organization_id, name, slug) values
      ('64314310-2001-4000-8000-000000000001', '${ORG}', 'Funil 6431', 'funil-6431')
    on conflict (id) do nothing;

    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
      ('64314310-3001-4000-8000-000000000001', '${ORG}',
       '64314310-2001-4000-8000-000000000001', 'Novo', 'novo', 1000)
    on conflict (id) do nothing;

    insert into public.contacts (id, organization_id, display_name) values
      ('64314310-4001-4000-8000-000000000001', '${ORG}', 'Contato 6431')
    on conflict (id) do nothing;

    insert into public.email_cadences (id, organization_id, name) values
      ('64314310-5001-4000-8000-000000000001', '${ORG}', 'Cadencia 6431')
    on conflict (id) do nothing;

    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, owner_user_id) values
      ('${L_A}', '${ORG}', '64314310-2001-4000-8000-000000000001',
       '64314310-3001-4000-8000-000000000001', 'Negocio da Ana', '${ANA}'),
      ('${L_BIA}', '${ORG}', '64314310-2001-4000-8000-000000000001',
       '64314310-3001-4000-8000-000000000001', 'Negocio da Bia', '${BIA}'),
      ('${L_B}', '${ORG}', '64314310-2001-4000-8000-000000000001',
       '64314310-3001-4000-8000-000000000001', 'Negocio do Caio', '${CAIO}'),
      ('${L_SEM}', '${ORG}', '64314310-2001-4000-8000-000000000001',
       '64314310-3001-4000-8000-000000000001', 'Negocio sem dono', null),
      ('${L_SOLO}', '${ORG}', '64314310-2001-4000-8000-000000000001',
       '64314310-3001-4000-8000-000000000001', 'Negocio do solo', '${SOLO}')
    on conflict (id) do nothing;

    insert into public.crm_lead_activities (id, organization_id, lead_id, source_module, type, payload) values
      ('64314310-a100-4000-8000-000000000001', '${ORG}', '${L_A}', 'invariant', 'note', '{}'::jsonb),
      ('64314310-a100-4000-8000-000000000002', '${ORG}', '${L_BIA}', 'invariant', 'note', '{}'::jsonb),
      ('64314310-a100-4000-8000-000000000003', '${ORG}', '${L_B}', 'invariant', 'note', '{}'::jsonb),
      ('64314310-a100-4000-8000-000000000004', '${ORG}', '${L_SEM}', 'invariant', 'note', '{}'::jsonb),
      ('64314310-a100-4000-8000-000000000005', '${ORG}', '${L_SOLO}', 'invariant', 'note', '{}'::jsonb)
    on conflict (id) do nothing;

    insert into public.crm_lead_links (id, organization_id, lead_id, target_kind, target_id, link_kind) values
      ('64314310-b100-4000-8000-000000000001', '${ORG}', '${L_A}', 'external', '64314310-9001-4000-8000-000000000001', 'reference'),
      ('64314310-b100-4000-8000-000000000002', '${ORG}', '${L_BIA}', 'external', '64314310-9001-4000-8000-000000000001', 'reference'),
      ('64314310-b100-4000-8000-000000000003', '${ORG}', '${L_B}', 'external', '64314310-9001-4000-8000-000000000001', 'reference'),
      ('64314310-b100-4000-8000-000000000004', '${ORG}', '${L_SEM}', 'external', '64314310-9001-4000-8000-000000000001', 'reference'),
      ('64314310-b100-4000-8000-000000000005', '${ORG}', '${L_SOLO}', 'external', '64314310-9001-4000-8000-000000000001', 'reference')
    on conflict (id) do nothing;

    insert into public.email_cadence_enrollments (id, organization_id, cadence_id, lead_id, contact_id) values
      ('64314310-c100-4000-8000-000000000001', '${ORG}', '64314310-5001-4000-8000-000000000001', '${L_A}', '64314310-4001-4000-8000-000000000001'),
      ('64314310-c100-4000-8000-000000000002', '${ORG}', '64314310-5001-4000-8000-000000000001', '${L_BIA}', '64314310-4001-4000-8000-000000000001'),
      ('64314310-c100-4000-8000-000000000003', '${ORG}', '64314310-5001-4000-8000-000000000001', '${L_B}', '64314310-4001-4000-8000-000000000001'),
      ('64314310-c100-4000-8000-000000000004', '${ORG}', '64314310-5001-4000-8000-000000000001', '${L_SEM}', '64314310-4001-4000-8000-000000000001'),
      ('64314310-c100-4000-8000-000000000005', '${ORG}', '64314310-5001-4000-8000-000000000001', '${L_SOLO}', '64314310-4001-4000-8000-000000000001')
    on conflict (id) do nothing;

    insert into public.email_cadence_events (id, organization_id, cadence_id, enrollment_id, lead_id, tipo) values
      ('64314310-d100-4000-8000-000000000001', '${ORG}', '64314310-5001-4000-8000-000000000001', '64314310-c100-4000-8000-000000000001', '${L_A}', 'inscrito'),
      ('64314310-d100-4000-8000-000000000002', '${ORG}', '64314310-5001-4000-8000-000000000001', '64314310-c100-4000-8000-000000000002', '${L_BIA}', 'inscrito'),
      ('64314310-d100-4000-8000-000000000003', '${ORG}', '64314310-5001-4000-8000-000000000001', '64314310-c100-4000-8000-000000000003', '${L_B}', 'inscrito'),
      ('64314310-d100-4000-8000-000000000004', '${ORG}', '64314310-5001-4000-8000-000000000001', '64314310-c100-4000-8000-000000000004', '${L_SEM}', 'inscrito'),
      ('64314310-d100-4000-8000-000000000005', '${ORG}', '64314310-5001-4000-8000-000000000001', '64314310-c100-4000-8000-000000000005', '${L_SOLO}', 'inscrito')
    on conflict (id) do nothing;
  `);
});

describe("#6431 — no own_and_sector o negócio do funil vê o setor do dono", () => {
  it("o atendente vê o próprio negócio e o do colega do setor; não vê o de outra loja", () => {
    expect(visiveis(ANA).sort()).toEqual([L_A, L_BIA].sort());
    expect(visiveis(CAIO)).toEqual([L_B]);
    expect(visiveis(BIA).sort()).toEqual([L_A, L_BIA].sort());
    expect(visiveis(SOLO)).toEqual([L_SOLO]);
  });

  it("negócio sem dono continua fora do atendente; gestor vê a organização", () => {
    expect(visiveis(ANA)).not.toContain(L_SEM);
    expect(visiveis(CAIO)).not.toContain(L_SEM);
    expect(visiveis(GERENTE).sort()).toEqual([...TODOS].sort());
  });

  it("a escrita (fn_can_view_lead) acompanha a leitura nos dois setores", () => {
    expect(podeVer(ANA, BIA)).toBe(true);
    expect(podeVer(ANA, ANA)).toBe(true);
    expect(podeVer(ANA, CAIO)).toBe(false);
    expect(podeVer(CAIO, ANA)).toBe(false);
    expect(podeVer(CAIO, CAIO)).toBe(true);
    expect(podeVer(ANA, null)).toBe(false);
    expect(podeVer(GERENTE, null)).toBe(true);
  });

  it("as quatro filhas seguem o mesmo escopo do negócio", () => {
    for (const tabela of [
      "crm_lead_activities",
      "crm_lead_links",
      "email_cadence_enrollments",
      "email_cadence_events",
    ]) {
      expect({ tabela, leads: filhosVisiveis(ANA, tabela).sort() }).toEqual({
        tabela,
        leads: [L_A, L_BIA].sort(),
      });
      expect({ tabela, leads: filhosVisiveis(CAIO, tabela) }).toEqual({
        tabela,
        leads: [L_B],
      });
    }
  });

  it("o atendente altera o negócio do colega do setor, mas não o de outra loja", () => {
    expect(writeCountAs(ANA, `update public.crm_leads set title = title where id = '${L_BIA}'`)).toBe(1);
    expect(writeCountAs(ANA, `update public.crm_leads set title = title where id = '${L_B}'`)).toBe(0);
  });

  it("os outros modos continuam iguais (own e own_and_unassigned)", () => {
    const modo = (valor: string) =>
      sql(`
        update public.organizations
           set settings = jsonb_set(settings, '{visibility_mode}', '"${valor}"'::jsonb)
         where id = '${ORG}';
      `);

    modo("own");
    try {
      expect(visiveis(ANA)).toEqual([L_A]);
      expect(visiveis(CAIO)).toEqual([L_B]);
    } finally {
      modo("own_and_sector");
    }

    modo("own_and_unassigned");
    try {
      expect(visiveis(ANA).sort()).toEqual([L_A, L_SEM].sort());
      expect(visiveis(CAIO).sort()).toEqual([L_B, L_SEM].sort());
    } finally {
      modo("own_and_sector");
    }
  });
});
