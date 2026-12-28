import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * `contato_pessoal` NAS TABELAS QUE O TOKEN DE INTEGRAÇÃO LÊ (migrations 9798 e 9804).
 *
 * O servidor filtra por este campo as leituras feitas por token (`lib/supabase/sem-pessoal.ts`).
 * As leituras abaixo rodam como `service_role`, o papel de quem filtra em produção: provam o
 * resultado e o privilégio juntos.
 */
const id = (n: number) => `e9798000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const OUTRA_ORG = id(2);
const COMUM = id(11);
const PESSOAL = id(12);
const FUNIL = id(21);
const ETAPA = id(22);
const NEGOCIO_COMUM = id(31);
const NEGOCIO_PESSOAL = id(32);
const DEMANDA_COMUM = id(41);
const DEMANDA_PESSOAL = id(42);
const FLUXO = id(51);
const VERSAO = id(52);

const TABELAS = [
  "crm_proposals", "crm_tasks", "demandas", "followup_enrollments", "cron_jobs", "crm_lead_activities", "people",
] as const;

/** linha → é pessoal? */
const PROPOSTAS = {
  [id(101)]: false,
  [id(102)]: true,
  [id(103)]: true, // contato comum, negócio pessoal
  [id(104)]: true, // contato pessoal, negócio comum
};
const TAREFAS = {
  [id(201)]: false, // sem vínculo nenhum
  [id(202)]: false, // contato, negócio e demanda comuns
  [id(203)]: true, // só pelo contato
  [id(204)]: true, // só pelo negócio
  [id(205)]: true, // só pela demanda
  [id(206)]: true, // contato comum, negócio pessoal
};
const DEMANDAS = { [DEMANDA_COMUM]: false, [DEMANDA_PESSOAL]: true };
const INSCRICOES = { [id(301)]: false, [id(302)]: true };
const RETORNOS = { [id(401)]: false, [id(402)]: true };
const ATIVIDADES = {
  [id(501)]: false, // negócio comum, sem contato na linha
  [id(502)]: true, // só pelo negócio
  [id(503)]: true, // só pelo contato
};
const PESSOAS = {
  [id(601)]: true, // só o contato pessoal
  [id(602)]: false, // só um contato comum
  [id(603)]: true, // um pessoal e um comum
  [id(604)]: false, // sem contato nenhum
  [id(605)]: false, // o contato pessoal é de outra organização
};
const LINHAS: Record<(typeof TABELAS)[number], Record<string, boolean>> = {
  crm_proposals: PROPOSTAS,
  crm_tasks: TAREFAS,
  demandas: DEMANDAS,
  followup_enrollments: INSCRICOES,
  cron_jobs: RETORNOS,
  crm_lead_activities: ATIVIDADES,
  people: PESSOAS,
};

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG}', 'token-9798', 'Token 9798', 'Token 9798');
    insert into public.contacts (id, organization_id, display_name, is_personal) values
      ('${COMUM}', '${ORG}', 'Comum', false), ('${PESSOAL}', '${ORG}', 'Pessoal', true);
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${ORG}', 'Funil', 'funil-9798');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${ETAPA}', '${ORG}', '${FUNIL}', 'Novo', 'novo', 1000);
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id) values
      ('${NEGOCIO_COMUM}', '${ORG}', '${FUNIL}', '${ETAPA}', 'Comum', '${COMUM}'),
      ('${NEGOCIO_PESSOAL}', '${ORG}', '${FUNIL}', '${ETAPA}', 'Pessoal', '${PESSOAL}');
    insert into public.demandas (id, organization_id, contact_id) values
      ('${DEMANDA_COMUM}', '${ORG}', '${COMUM}'), ('${DEMANDA_PESSOAL}', '${ORG}', '${PESSOAL}');
    insert into public.crm_proposals (id, organization_id, lead_id, contact_id, titulo, status) values
      ('${id(101)}', '${ORG}', '${NEGOCIO_COMUM}', '${COMUM}', 'Comum', 'rascunho'),
      ('${id(102)}', '${ORG}', '${NEGOCIO_PESSOAL}', '${PESSOAL}', 'Pessoal', 'rascunho'),
      ('${id(103)}', '${ORG}', '${NEGOCIO_PESSOAL}', '${COMUM}', 'Negócio pessoal', 'substituida'),
      ('${id(104)}', '${ORG}', '${NEGOCIO_COMUM}', '${PESSOAL}', 'Contato pessoal', 'substituida');
    insert into public.crm_tasks (id, organization_id, title, contact_id, lead_id, demanda_id) values
      ('${id(201)}', '${ORG}', 't', null, null, null),
      ('${id(202)}', '${ORG}', 't', '${COMUM}', '${NEGOCIO_COMUM}', '${DEMANDA_COMUM}'),
      ('${id(203)}', '${ORG}', 't', '${PESSOAL}', null, null),
      ('${id(204)}', '${ORG}', 't', null, '${NEGOCIO_PESSOAL}', null),
      ('${id(205)}', '${ORG}', 't', null, null, '${DEMANDA_PESSOAL}'),
      ('${id(206)}', '${ORG}', 't', '${COMUM}', '${NEGOCIO_PESSOAL}', null);
    insert into public.followup_flow_pointers (id, organization_id, name) values ('${FLUXO}', '${ORG}', 'Fluxo 9798');
    insert into public.followup_flow_versions (id, organization_id, graph) values ('${VERSAO}', '${ORG}', '{}'::jsonb);
    insert into public.followup_enrollments (id, organization_id, pointer_id, version_id, contact_id, current_node_id, status) values
      ('${id(301)}', '${ORG}', '${FLUXO}', '${VERSAO}', '${COMUM}', 'n', 'completed'),
      ('${id(302)}', '${ORG}', '${FLUXO}', '${VERSAO}', '${PESSOAL}', 'n', 'completed');
    insert into public.cron_jobs (id, organization_id, contact_id, kind, next_run_at, enabled) values
      ('${id(401)}', '${ORG}', '${COMUM}', 'at', now(), false),
      ('${id(402)}', '${ORG}', '${PESSOAL}', 'at', now(), false);
    insert into public.crm_lead_activities (id, organization_id, lead_id, contact_id, source_module, type) values
      ('${id(501)}', '${ORG}', '${NEGOCIO_COMUM}', null, 'crm', 'note'),
      ('${id(502)}', '${ORG}', '${NEGOCIO_PESSOAL}', null, 'crm', 'note'),
      ('${id(503)}', '${ORG}', '${NEGOCIO_COMUM}', '${PESSOAL}', 'crm', 'note');
    insert into public.people (id, organization_id, full_name) values
      ${Object.keys(PESSOAS).map((x) => `('${x}', '${ORG}', 'Pessoa')`).join(", ")};
    insert into public.contacts (organization_id, display_name, is_personal, person_id) values
      ('${ORG}', 'Pessoal', true, '${id(601)}'),
      ('${ORG}', 'Comum', false, '${id(602)}'),
      ('${ORG}', 'Pessoal', true, '${id(603)}'), ('${ORG}', 'Comum', false, '${id(603)}');
    -- O gatilho recusa o vínculo entre organizações; sem ele, a função ainda confere a organização.
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${OUTRA_ORG}', 'token-9804', 'Token 9804', 'Token 9804');
    set session_replication_role = replica;
    insert into public.contacts (organization_id, display_name, is_personal, person_id)
      values ('${OUTRA_ORG}', 'De outra organização', true, '${id(605)}');
    set session_replication_role = origin;
  `);
});

describe("contato_pessoal por tabela (migrations 9798 e 9804)", () => {
  it.each(TABELAS)("%s: cada linha diz se é de contato pessoal", (tabela) => {
    const ids = Object.keys(LINHAS[tabela]).map((x) => `'${x}'`).join(",");
    const saida = sql(`
      set role service_role;
      select jsonb_object_agg(x.id, public.contato_pessoal(x)) from public.${tabela} x where x.id in (${ids});
    `);
    expect(JSON.parse(lastLine(saida))).toEqual(LINHAS[tabela]);
  });

  it.each(TABELAS)("%s: só o servidor executa", (tabela) => {
    const papeis = sql(`
      select string_agg(r || '=' || has_function_privilege(r, 'public.contato_pessoal(public.${tabela})', 'execute'), ',' order by r)
        from unnest(array['anon', 'authenticated', 'service_role']) r;
    `);
    expect(papeis).toBe("anon=false,authenticated=false,service_role=true");
  });
});
