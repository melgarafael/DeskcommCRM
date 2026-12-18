import { execFileSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

/**
 * #4918, parte (a) — O GANHO DO AGENTE DE IA NO DESEMPENHO, por atendente.
 *
 * ═══ O que este arquivo prova ═══
 *
 * A tela «Performance por atendente» contava só negócio com `owner_user_id`
 * (`fn_attendant_metrics`, bloco `lead_agg`): negócio cujo dono é o AGENTE
 * (`owner_agent_id`, `owner_kind = 'ai'`) e negócio sem dono nenhum sumiam da
 * conta sem aparecer em lugar nenhum. E o ganho que o agente ajudou a fechar
 * aparecia como se fosse trabalho só do humano.
 *
 * As quatro provas, contra o banco REAL do baseline:
 *
 *   1. **fechado com o agente** — o atendente cujo contato falou com o agente de
 *      IA antes do fechamento tem `won_with_agent` > 0, e esse número é um
 *      SUBSET de `won` (nunca um pote separado);
 *   2. **fechado só pelo humano** — o atendente sem turno de agente no contato
 *      tem `won_with_agent = 0` e `won` intacto;
 *   3. **sem atribuição inventada** — negócio com o AGENTE como dono vai para
 *      `ai_agents`, negócio sem dono nenhum vai para `no_owner`; nenhum dos dois
 *      é carimbado num atendente humano;
 *   4. **o total de antes NÃO se moveu** — a soma de `won` dos atendentes é
 *      exatamente a contagem de negócios ganhos com dono humano na janela, e a
 *      união das três partes (atendentes + agentes + sem dono) é TODO ganho da
 *      organização na janela.
 *
 * E a PRÉVIA (turno `is_dry_run`, organização C) não conta como participação.
 *
 * E o isolamento entre organizações: a organização B tem os seus números, e a
 * leitura de A não enxerga nenhum deles.
 *
 * Namespace `c4918…` (exclusivo deste arquivo). Sem PII: `@invariant.test`.
 * Timestamps LITERAIS para agregação determinística.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error(
    "TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)",
  );
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      containerName,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-tA",
      "-f",
      "-",
    ],
    { input: script, encoding: "utf8" },
  ).trim();
}

const ORG = "c4918000-0000-4000-8000-000000000001";
const ORG_B = "c4918000-0000-4000-8000-000000000002";

const MANAGER = "c4918111-0000-4000-8000-000000000001";
const ATENDENTE_A = "c4918111-0000-4000-8000-000000000002";
const ATENDENTE_B = "c4918111-0000-4000-8000-000000000003";
const MANAGER_B = "c4918111-0000-4000-8000-000000000004";

const AGENTE_IA = "c4918222-0000-4000-8000-000000000001";
const AGENTE_IA_B = "c4918222-0000-4000-8000-000000000002";

const FUNIL = "c4918333-0000-4000-8000-000000000001";
const ETAPA_GANHA = "c4918333-0000-4000-8000-000000000002";
const ETAPA_PERDIDA = "c4918333-0000-4000-8000-000000000003";
const FUNIL_B = "c4918333-0000-4000-8000-000000000004";
const ETAPA_GANHA_B = "c4918333-0000-4000-8000-000000000005";

const CONTATO_A = "c4918444-0000-4000-8000-000000000001";
const CONTATO_B = "c4918444-0000-4000-8000-000000000002";
const CONTATO_SEM_DONO = "c4918444-0000-4000-8000-000000000003";
const CONTATO_AGENTE = "c4918444-0000-4000-8000-000000000004";
const CONTATO_B_ORG = "c4918444-0000-4000-8000-000000000005";

const NEGOCIO_A = "c4918555-0000-4000-8000-000000000001";
const NEGOCIO_B = "c4918555-0000-4000-8000-000000000002";
const NEGOCIO_AGENTE = "c4918555-0000-4000-8000-000000000003";
const NEGOCIO_SEM_DONO = "c4918555-0000-4000-8000-000000000004";
const NEGOCIO_SEM_DONO_PERDIDO = "c4918555-0000-4000-8000-000000000005";
const NEGOCIO_OUTRA_ORG = "c4918555-0000-4000-8000-000000000006";

const TURNO = "c4918666-0000-4000-8000-000000000001";
const JOB = "c4918666-0000-4000-8000-000000000002";

/**
 * A PRÉVIA numa organização própria (C), para não mexer nas contas de A e B: o
 * «Sugerir resposta» do Inbox roda o agente em modo prévia sobre o contato REAL
 * e grava turno `completed` com `is_dry_run = true` e `preview_run_id` no lugar
 * do `job_id`. Esse turno não respondeu ao contato — não é participação.
 */
const ORG_C = "c4918000-0000-4000-8000-000000000003";
const MANAGER_C = "c4918111-0000-4000-8000-000000000005";
const ATENDENTE_C = "c4918111-0000-4000-8000-000000000006";
const FUNIL_C = "c4918333-0000-4000-8000-000000000006";
const ETAPA_GANHA_C = "c4918333-0000-4000-8000-000000000007";
const CONTATO_PREVIA = "c4918444-0000-4000-8000-000000000006";
const NEGOCIO_PREVIA = "c4918555-0000-4000-8000-000000000007";
const TURNO_PREVIA = "c4918666-0000-4000-8000-000000000003";

/** A janela do relatório; todos os fechamentos abaixo caem DENTRO dela. */
const DE = "2026-11-01T00:00:00+00";
const ATE = "2026-11-02T00:00:00+00";

/** O fechamento dos negócios — determinístico, dentro da janela. */
const FECHADO_EM = "2026-11-01T12:00:00+00";
/** O turno do agente: ANTES do fechamento (a regra da issue, "antes do fechamento"). */
const TURNO_EM = "2026-11-01T11:00:00+00";

type Linha = {
  user_id: string;
  won: number;
  lost: number;
  conversations_handled: number;
  won_with_agent?: number;
};

type Metrica = {
  attendants: Linha[];
  ai_agents?: Array<{ agent_id: string; won: number; lost: number }>;
  no_owner?: { won: number; lost: number };
};

/**
 * Chama a RPC como um usuário `authenticated` — o MESMO caminho da rota
 * (client de sessão ⇒ RLS ativa). `set_config` imprime uma linha antes da
 * função, então a última linha da saída é o jsonb.
 */
function metricasComo(userId: string, org = ORG, pOwner: string | null = null): Metrica {
  const owner = pOwner === null ? "null" : `'${pOwner}'`;
  const out = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    select public.fn_attendant_metrics('${org}', '${DE}', '${ATE}', ${owner}, null)::text;
  `);
  const ultima = out.split("\n").pop();
  if (ultima === undefined) throw new Error(`saída vazia do psql: ${out}`);
  return JSON.parse(ultima) as Metrica;
}

function linhaDe(metrica: Metrica, userId: string): Linha {
  const linha = metrica.attendants.find((a) => a.user_id === userId);
  if (!linha) throw new Error(`atendente ${userId} fora da resposta: ${JSON.stringify(metrica)}`);
  return linha;
}

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${MANAGER}',   'g4918-manager@invariant.test'),
      ('${ATENDENTE_A}', 'g4918-atendente-a@invariant.test'),
      ('${ATENDENTE_B}', 'g4918-atendente-b@invariant.test'),
      ('${MANAGER_B}', 'g4918-manager-b@invariant.test'),
      ('${MANAGER_C}', 'g4918-manager-c@invariant.test'),
      ('${ATENDENTE_C}', 'g4918-atendente-c@invariant.test')
    on conflict do nothing;

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}',   'g4918-org',   'G4918 Org',   'G4918 Org'),
      ('${ORG_B}', 'g4918-org-b', 'G4918 Org B', 'G4918 Org B'),
      ('${ORG_C}', 'g4918-org-c', 'G4918 Org C', 'G4918 Org C')
    on conflict do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${MANAGER}',     '${ORG}',   'manager', now()),
      ('${ATENDENTE_A}', '${ORG}',   'agent',   now()),
      ('${ATENDENTE_B}', '${ORG}',   'agent',   now()),
      ('${MANAGER_B}',   '${ORG_B}', 'manager', now()),
      ('${MANAGER_C}',   '${ORG_C}', 'manager', now()),
      ('${ATENDENTE_C}', '${ORG_C}', 'agent',   now())
    on conflict do nothing;

    insert into public.crm_pipelines (id, organization_id, name, slug) values
      ('${FUNIL}',   '${ORG}',   'Vendas 4918', 'g4918-vendas'),
      ('${FUNIL_B}', '${ORG_B}', 'Vendas 4918', 'g4918-vendas-b'),
      ('${FUNIL_C}', '${ORG_C}', 'Vendas 4918', 'g4918-vendas-c')
    on conflict do nothing;

    insert into public.crm_stages
      (id, organization_id, pipeline_id, name, slug, position, is_won, is_lost) values
      ('${ETAPA_GANHA}',   '${ORG}',   '${FUNIL}',   'Ganho',    'g4918-ganho',   2, true,  false),
      ('${ETAPA_PERDIDA}', '${ORG}',   '${FUNIL}',   'Perdido',  'g4918-perdido', 3, false, true),
      ('${ETAPA_GANHA_B}', '${ORG_B}', '${FUNIL_B}', 'Ganho',    'g4918-ganho-b', 2, true,  false),
      ('${ETAPA_GANHA_C}', '${ORG_C}', '${FUNIL_C}', 'Ganho',    'g4918-ganho-c', 2, true,  false)
    on conflict do nothing;

    insert into public.contacts (id, organization_id, name, phone_number) values
      ('${CONTATO_A}',         '${ORG}',   'Contato A',         '+5511900000001'),
      ('${CONTATO_B}',         '${ORG}',   'Contato B',         '+5511900000002'),
      ('${CONTATO_SEM_DONO}',  '${ORG}',   'Contato sem dono',  '+5511900000003'),
      ('${CONTATO_AGENTE}',    '${ORG}',   'Contato do agente', '+5511900000004'),
      ('${CONTATO_B_ORG}',     '${ORG_B}', 'Contato B org',     '+5511900000005'),
      ('${CONTATO_PREVIA}',    '${ORG_C}', 'Contato da prévia', '+5511900000006')
    on conflict do nothing;

    insert into public.ai_agents (id, organization_id, name, system_prompt) values
      ('${AGENTE_IA}',   '${ORG}',   'Agente de vendas 4918', 'Conduza o funil.'),
      ('${AGENTE_IA_B}', '${ORG_B}', 'Agente de vendas 4918', 'Conduza o funil.')
    on conflict do nothing;

    -- O turno CONCLUÍDO do agente no contato do atendente A. É o que a issue
    -- propõe como régua: "o agente que respondeu o contato antes do fechamento".
    insert into public.agent_turn_traces
      (id, organization_id, job_id, contact_id, agent_id, status, created_at) values
      ('${TURNO}', '${ORG}', '${JOB}', '${CONTATO_A}', '${AGENTE_IA}', 'completed', '${TURNO_EM}')
    on conflict do nothing;

    -- (a) fechado com o agente: dono HUMANO, contato com turno do agente.
    insert into public.crm_leads
      (id, organization_id, pipeline_id, stage_id, contact_id, title, status, closed_at,
       owner_user_id, owner_kind, value_cents) values
      ('${NEGOCIO_A}', '${ORG}', '${FUNIL}', '${ETAPA_GANHA}', '${CONTATO_A}',
       'Fechado com o agente', 'won', '${FECHADO_EM}', '${ATENDENTE_A}', 'user', 100000)
    on conflict do nothing;

    -- (b) fechado só pelo humano: contato SEM turno de agente.
    insert into public.crm_leads
      (id, organization_id, pipeline_id, stage_id, contact_id, title, status, closed_at,
       owner_user_id, owner_kind, value_cents) values
      ('${NEGOCIO_B}', '${ORG}', '${FUNIL}', '${ETAPA_GANHA}', '${CONTATO_B}',
       'Fechado pelo humano', 'won', '${FECHADO_EM}', '${ATENDENTE_B}', 'user', 50000)
    on conflict do nothing;

    -- (c) o AGENTE é o dono do negócio (owner_kind = 'ai' exige owner_user_id nulo).
    insert into public.crm_leads
      (id, organization_id, pipeline_id, stage_id, contact_id, title, status, closed_at,
       owner_agent_id, owner_kind, value_cents) values
      ('${NEGOCIO_AGENTE}', '${ORG}', '${FUNIL}', '${ETAPA_GANHA}', '${CONTATO_AGENTE}',
       'Fechado pelo agente', 'won', '${FECHADO_EM}', '${AGENTE_IA}', 'ai', 70000)
    on conflict do nothing;

    -- (c') sem dono nenhum: ganho e perda, para o balde declarado.
    insert into public.crm_leads
      (id, organization_id, pipeline_id, stage_id, contact_id, title, status, closed_at,
       lost_reason) values
      ('${NEGOCIO_SEM_DONO}', '${ORG}', '${FUNIL}', '${ETAPA_GANHA}', '${CONTATO_SEM_DONO}',
       'Ganho sem dono', 'won', '${FECHADO_EM}', null)
    on conflict do nothing;

    insert into public.crm_leads
      (id, organization_id, pipeline_id, stage_id, contact_id, title, status, closed_at,
       lost_reason) values
      ('${NEGOCIO_SEM_DONO_PERDIDO}', '${ORG}', '${FUNIL}', '${ETAPA_PERDIDA}', '${CONTATO_SEM_DONO}',
       'Perdido sem dono', 'lost', '${FECHADO_EM}', 'no_response')
    on conflict do nothing;

    -- (d) a OUTRA organização, com os seus próprios números.
    insert into public.crm_leads
      (id, organization_id, pipeline_id, stage_id, contact_id, title, status, closed_at,
       owner_agent_id, owner_kind, value_cents) values
      ('${NEGOCIO_OUTRA_ORG}', '${ORG_B}', '${FUNIL_B}', '${ETAPA_GANHA_B}', '${CONTATO_B_ORG}',
       'Ganho da org B', 'won', '${FECHADO_EM}', '${AGENTE_IA_B}', 'ai', 99000)
    on conflict do nothing;

    -- (e) a PRÉVIA: contato real com SÓ turno de prévia antes do fechamento, e
    -- o ganho com dono humano.
    insert into public.agent_turn_traces
      (id, organization_id, job_id, preview_run_id, contact_id, is_dry_run, status, created_at)
    values
      ('${TURNO_PREVIA}', '${ORG_C}', null, 'previa-4918', '${CONTATO_PREVIA}', true,
       'completed', '${TURNO_EM}')
    on conflict do nothing;

    insert into public.crm_leads
      (id, organization_id, pipeline_id, stage_id, contact_id, title, status, closed_at,
       owner_user_id, owner_kind, value_cents) values
      ('${NEGOCIO_PREVIA}', '${ORG_C}', '${FUNIL_C}', '${ETAPA_GANHA_C}', '${CONTATO_PREVIA}',
       'Fechado pelo humano, com prévia', 'won', '${FECHADO_EM}', '${ATENDENTE_C}', 'user', 30000)
    on conflict do nothing;
  `);
});

describe("#4918 — o ganho do agente de IA no desempenho do atendente", () => {
  it("fechado COM o agente: o atendente do contato mostra o ganho e declara a parte do agente", () => {
    const linha = linhaDe(metricasComo(MANAGER), ATENDENTE_A);
    // O total do atendente não muda de significado: é o ganho com dono humano.
    expect(linha.won).toBe(1);
    // E o campo NOVO diz quantos desses tiveram o agente no contato.
    expect(linha.won_with_agent).toBe(1);
    // Subset, nunca pote paralelo: a parte do agente não pode passar do total.
    expect(linha.won_with_agent).toBeLessThanOrEqual(linha.won);
  });

  it("fechado só pelo HUMANO: o campo novo é 0 e o total continua 1", () => {
    const linha = linhaDe(metricasComo(MANAGER), ATENDENTE_B);
    expect(linha.won).toBe(1);
    expect(linha.won_with_agent).toBe(0);
  });

  it("negócio com o AGENTE como dono ganha linha própria, em vez de sumir", () => {
    const metrica = metricasComo(MANAGER);
    expect(metrica.ai_agents).toEqual([{ agent_id: AGENTE_IA, won: 1, lost: 0 }]);
    // E não é carimbado em nenhum atendente humano.
    expect(metrica.attendants.some((a) => a.won > 1)).toBe(false);
  });

  it("negócio SEM dono nenhum é declarado em `no_owner`, em vez de desaparecer", () => {
    expect(metricasComo(MANAGER).no_owner).toEqual({ won: 1, lost: 1 });
  });

  it("a soma das partes é o total de ANTES, e a união das três cobre todo ganho da janela", () => {
    const metrica = metricasComo(MANAGER);

    // O total de antes: ganhos da janela com dono HUMANO (o filtro antigo do lead_agg).
    const wonComDonoHumano = Number(
      sql(`
        select count(*) from public.crm_leads
         where organization_id = '${ORG}' and status = 'won'
           and closed_at >= '${DE}' and closed_at < '${ATE}'
           and owner_user_id is not null;
      `),
    );
    const somaDosAtendentes = metrica.attendants.reduce((soma, a) => soma + a.won, 0);
    // A métrica antiga não treslouca: a soma de `won` é exatamente o número de antes.
    expect(somaDosAtendentes).toBe(wonComDonoHumano);

    // E o ganho da organização inteiro é a união das três partes, sem sobra e sem
    // sobreposição: atendentes (dono humano) + agentes (dono agente) + sem dono.
    const wonDaOrganizacao = Number(
      sql(`
        select count(*) from public.crm_leads
         where organization_id = '${ORG}' and status = 'won'
           and closed_at >= '${DE}' and closed_at < '${ATE}';
      `),
    );
    const somaDosAgentes = (metrica.ai_agents ?? []).reduce((soma, a) => soma + a.won, 0);
    expect(somaDosAtendentes + somaDosAgentes + (metrica.no_owner?.won ?? 0)).toBe(
      wonDaOrganizacao,
    );
  });

  it("organização A não vê o número da B — e a B vê o dela", () => {
    const daA = metricasComo(MANAGER);
    expect((daA.ai_agents ?? []).map((a) => a.agent_id)).not.toContain(AGENTE_IA_B);
    expect(daA.attendants).toHaveLength(2);

    const daB = metricasComo(MANAGER_B, ORG_B);
    expect(daB.ai_agents).toEqual([{ agent_id: AGENTE_IA_B, won: 1, lost: 0 }]);
    expect(daB.no_owner).toEqual({ won: 0, lost: 0 });
    expect(daB.attendants).toEqual([]);
  });

  it("turno de PRÉVIA no contato não é participação do agente: `won_with_agent` fica 0", () => {
    // A semeadura tem de estar lá: sem o turno de prévia este caso passaria à toa.
    expect(
      sql(`select count(*) from public.agent_turn_traces
            where id = '${TURNO_PREVIA}' and is_dry_run and status = 'completed'
              and contact_id = '${CONTATO_PREVIA}';`),
    ).toBe("1");
    const linha = linhaDe(metricasComo(MANAGER_C, ORG_C), ATENDENTE_C);
    expect(linha.won).toBe(1);
    expect(linha.won_with_agent).toBe(0);
  });

  it("com o filtro de atendente, o ganho do agente e o sem dono NÃO são dele", () => {
    const soDoA = metricasComo(MANAGER, ORG, ATENDENTE_A);
    expect(soDoA.attendants.map((a) => a.user_id)).toEqual([ATENDENTE_A]);
    expect(soDoA.ai_agents).toEqual([]);
    expect(soDoA.no_owner).toEqual({ won: 0, lost: 0 });
  });
});
