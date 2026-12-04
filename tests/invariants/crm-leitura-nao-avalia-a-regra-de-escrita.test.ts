import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * A LEITURA DO BLOCO DO CRM NÃO AVALIA A REGRA DE ESCRITA
 * (migration 9620, #5422, fatia 7).
 *
 * As policies de escrita de `crm_pipelines`, `crm_stages`, `crm_tasks`,
 * `crm_proposal_items` e `crm_lead_attachments` não declaravam `for`, logo eram
 * `for all`. `for all` vale também para SELECT, e as permissivas somam por OR:
 * todo `select` dessas tabelas avaliava os helpers de escrita
 * (`fn_is_platform_admin_full()`, `fn_role_at_least(organization_id, …)` e o
 * `exists` da proposta/do negócio) — `security definer`, que não se expandem e
 * rodam UMA VEZ POR LINHA — antes do filtro da tela. É o defeito que a 0553
 * consertou em `catalog_products_write` e que as 9602, 9612–9615 e 9619 consertaram na IA,
 * nas campanhas, na agenda, na ficha do cliente, no financeiro e na
 * administração do tenant.
 *
 * O que o conserto não pode mudar fica preso aqui:
 *   1. nenhuma das 5 tem policy para ALL, e a escrita é insert/update/delete
 *      com o nome que as cercas conferem preservado no UPDATE (`*_write`);
 *   2. o ALCANCE é idêntico por COMANDO, comparado LINHA A LINHA sobre as linhas
 *      semeadas — INSERT pelo WITH CHECK, UPDATE por USING+CHECK, DELETE pelo
 *      USING — e não por leitura do SQL;
 *   3. o número de chamadas ao helper da escrita, CONTADO (não cronometrado), é
 *      zero com o conserto e volta a crescer por linha com a `for all` de volta.
 *
 * ─── A SONDA, e por que ela é `crm_pipelines` ─────────────────────────────────
 *
 * O teste de efeito precisa de uma tabela em que o termo de escrita sobreviva ao
 * planner. `A OR (A AND B)` é absorvido para `A`: uma sonda cuja escrita fosse
 * `leitura AND papel` mediria ZERO mesmo com a `for all` de volta — zero por
 * instrumento cego, não por conserto. É o caso de `crm_proposal_items` e de
 * `crm_lead_attachments`, onde a escrita é literalmente `leitura AND papel`;
 * elas entram na prova de ALCANCE, não na de CONTAGEM. Em `crm_pipelines` a
 * escrita é `_full OR (org AND manager)` e a leitura `org OR plataforma`: lida
 * de FORA da organização, os termos de organização são falsos e sobra `_full`
 * SOZINHO — sem par para absorver, e por linha, porque é o qual da RLS.
 *
 * ─── Por que a comparação de alcance roda como `postgres` ────────────────────
 *
 * Aqui a expressão de duas das cinco policies cita o NEGÓCIO PAI (`exists` em
 * `crm_leads`) e a PROPOSTA (`exists` em `crm_proposals`). Rodando como
 * `authenticated`, a RLS dessas tabelas-filhas esconderia as linhas do próprio
 * fixture e o `exists` daria falso para os DOIS lados — igualdade por cegueira
 * do instrumento. A comparação avalia o TEXTO da expressão sobre as linhas
 * semeadas, então roda sem RLS de propósito: quem precisa de `authenticated` é a
 * prova de CONTAGEM, e é lá que ela é usada.
 *
 * Conectar como `postgres` na prova de contagem mediria NADA (rolbypassrls = t).
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

/** Saída de dados do psql, sem as linhas de comando (`SET`, `BEGIN`, o JSON do claims…). */
function dados(script: string): string[] {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres",
      "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8" },
  )
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l !== "" && !/^(SET|RESET|BEGIN|COMMIT|ROLLBACK|DO|INSERT 0 \d+|UPDATE \d+|DELETE \d+)$/.test(l) && !l.startsWith('{"sub"'));
}

function comoUsuario(userId: string, script: string): string[] {
  return dados(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${script}
  `);
}

function noBanco(script: string): string {
  return dados(`reset role;\n${script}`).at(-1) ?? "";
}

const ORG_A = "ffffffff-5422-7000-8000-0000000000aa";
const ORG_B = "ffffffff-5422-7000-8000-0000000000bb";
const ADMIN_A = "ffffffff-5422-7000-8000-0000000000a1";
const MANAGER_A = "ffffffff-5422-7000-8000-0000000000a2";
const AGENT_A = "ffffffff-5422-7000-8000-0000000000a3";
const VIEWER_A = "ffffffff-5422-7000-8000-0000000000a4";
const ADMIN_B = "ffffffff-5422-7000-8000-0000000000b1";
const FULL = "ffffffff-5422-7000-8000-0000000000f1";
const READONLY = "ffffffff-5422-7000-8000-0000000000f2";

const PAPEIS = [ADMIN_A, MANAGER_A, AGENT_A, VIEWER_A, ADMIN_B, FULL, READONLY];
/** 300 linhas: a chamada é por linha, e 300 não se confunde com ruído de arredondamento. */
const LINHAS = 300;

const PIPELINE_A = "ffffffff-5422-7000-8000-0000000000c1";
const PIPELINE_B = "ffffffff-5422-7000-8000-0000000000c2";
const STAGE_A = "ffffffff-5422-7000-8000-0000000000d1";
const STAGE_B = "ffffffff-5422-7000-8000-0000000000d2";
const CONTACT_A = "ffffffff-5422-7000-8000-0000000000e1";
const CONTACT_B = "ffffffff-5422-7000-8000-0000000000e2";
const LEAD_A = "ffffffff-5422-7000-8000-0000000000f3";
const LEAD_B = "ffffffff-5422-7000-8000-0000000000f4";
const PROPOSTA_RASCUNHO_A = "ffffffff-5422-7000-8000-000000000101";
const PROPOSTA_ENVIADA_A = "ffffffff-5422-7000-8000-000000000102";
const PROPOSTA_RASCUNHO_B = "ffffffff-5422-7000-8000-000000000103";

beforeAll(() => {
  dados(`
    insert into auth.users (id, email) values
      ('${ADMIN_A}',   'admin-5422g@invariant.test'),
      ('${MANAGER_A}', 'manager-5422g@invariant.test'),
      ('${AGENT_A}',   'agent-5422g@invariant.test'),
      ('${VIEWER_A}',  'viewer-5422g@invariant.test'),
      ('${ADMIN_B}',   'admin-b-5422g@invariant.test'),
      ('${FULL}',      'full-5422g@invariant.test'),
      ('${READONLY}',  'readonly-5422g@invariant.test')
    on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'crm-5422g-a', 'CRM 5422g A', 'CRM 5422g A'),
      ('${ORG_B}', 'crm-5422g-b', 'CRM 5422g B', 'CRM 5422g B')
    on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ADMIN_A}',   '${ORG_A}', 'admin',   now()),
      ('${MANAGER_A}', '${ORG_A}', 'manager', now()),
      ('${AGENT_A}',   '${ORG_A}', 'agent',   now()),
      ('${VIEWER_A}',  '${ORG_A}', 'viewer',  now()),
      ('${ADMIN_B}',   '${ORG_B}', 'admin',   now())
    on conflict do nothing;
    delete from public.platform_admins where user_id in ('${FULL}', '${READONLY}');
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason) values
      ('${FULL}',     '${FULL}', 'full',             false, 'invariante 5422g CRM'),
      ('${READONLY}', '${FULL}', 'support_readonly', false, 'invariante 5422g CRM');

    insert into public.crm_pipelines (id, organization_id, name, slug, position) values
      ('${PIPELINE_A}', '${ORG_A}', 'Funil da sonda', 'sonda-5422g-a', 1000),
      ('${PIPELINE_B}', '${ORG_B}', 'Funil B',        'sonda-5422g-b', 1000)
    on conflict (id) do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
      ('${STAGE_A}', '${ORG_A}', '${PIPELINE_A}', 'Entrada', 'entrada-5422g-a', 1000),
      ('${STAGE_B}', '${ORG_B}', '${PIPELINE_B}', 'Entrada', 'entrada-5422g-b', 1000)
    on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, display_name) values
      ('${CONTACT_A}', '${ORG_A}', 'Contato 5422g A'),
      ('${CONTACT_B}', '${ORG_B}', 'Contato 5422g B')
    on conflict (id) do nothing;
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title) values
      ('${LEAD_A}', '${ORG_A}', '${PIPELINE_A}', '${STAGE_A}', 'Negócio 5422g A'),
      ('${LEAD_B}', '${ORG_B}', '${PIPELINE_B}', '${STAGE_B}', 'Negócio 5422g B')
    on conflict (id) do nothing;

    -- Os pontos de dono de 'crm_tasks': a tarefa do agente, a do admin, a sem
    -- responsável (o recorte por dono da #2902 só é exercitado com dono presente)
    -- e uma na OUTRA organização.
    delete from public.crm_tasks where organization_id in ('${ORG_A}', '${ORG_B}');
    insert into public.crm_tasks (organization_id, title, assigned_to, created_by) values
      ('${ORG_A}', 'Tarefa do agente',  '${AGENT_A}', '${ADMIN_A}'),
      ('${ORG_A}', 'Tarefa do admin',   '${ADMIN_A}', '${ADMIN_A}'),
      ('${ORG_A}', 'Tarefa sem dono',   null,         '${ADMIN_A}'),
      ('${ORG_B}', 'Tarefa da outra',   '${ADMIN_B}', '${ADMIN_B}');

    insert into public.crm_proposals (id, organization_id, lead_id, contact_id, status, titulo) values
      ('${PROPOSTA_RASCUNHO_A}', '${ORG_A}', '${LEAD_A}', '${CONTACT_A}', 'rascunho', 'Proposta rascunho A'),
      ('${PROPOSTA_ENVIADA_A}',  '${ORG_A}', '${LEAD_A}', '${CONTACT_A}', 'enviada',  'Proposta enviada A'),
      ('${PROPOSTA_RASCUNHO_B}', '${ORG_B}', '${LEAD_B}', '${CONTACT_B}', 'rascunho', 'Proposta rascunho B')
    on conflict (id) do nothing;
    delete from public.crm_proposal_items where organization_id in ('${ORG_A}', '${ORG_B}');
    insert into public.crm_proposal_items (organization_id, proposal_id, descricao, quantidade, preco_unitario_cents, position) values
      ('${ORG_A}', '${PROPOSTA_RASCUNHO_A}', 'Item do rascunho A', 1, 1000, 1),
      ('${ORG_A}', '${PROPOSTA_ENVIADA_A}',  'Item da enviada A',  1, 1000, 1),
      ('${ORG_B}', '${PROPOSTA_RASCUNHO_B}', 'Item do rascunho B', 1, 1000, 1);

    -- Anexo: o do negócio da própria organização, um apontando negócio de OUTRA
    -- organização (o exists do vínculo tem de recusar) e um da outra.
    delete from public.crm_lead_attachments where organization_id in ('${ORG_A}', '${ORG_B}');
    insert into public.crm_lead_attachments (organization_id, lead_id, field_key, file_name, file_size, mime_type, storage_path, created_by) values
      ('${ORG_A}', '${LEAD_A}', 'anexo', 'a.txt', 1, 'text/plain', '${ORG_A}/leads/${LEAD_A}/anexo/a.txt', '${ADMIN_A}'),
      ('${ORG_A}', '${LEAD_B}', 'anexo', 'b.txt', 1, 'text/plain', '${ORG_A}/leads/${LEAD_B}/anexo/b.txt', '${ADMIN_A}'),
      ('${ORG_B}', '${LEAD_B}', 'anexo', 'c.txt', 1, 'text/plain', '${ORG_B}/leads/${LEAD_B}/anexo/c.txt', '${ADMIN_B}');

    -- As 300 da SONDA: funis comuns da ORG_A, lidos por quem é admin da ORG_B.
    delete from public.crm_pipelines
     where organization_id = '${ORG_A}' and slug like 'sondaf%';
    insert into public.crm_pipelines (organization_id, name, slug, position)
      select '${ORG_A}', 'Sonda 5422g ' || g, 'sondaf' || g, 2000 + g
        from generate_series(1, ${LINHAS}) g;
  `);
});

/** `qual` e `with_check` vivos de cada comando da tabela. */
const CATALOGO = new Map<string, Record<string, { usando: string; check: string }>>();

function policiesVivas(tabela: string): Record<string, { usando: string; check: string }> {
  const guardado = CATALOGO.get(tabela);
  if (guardado) return guardado;
  const mapa: Record<string, { usando: string; check: string }> = {};
  for (const linha of dados(`
    select cmd || E'\\t' || replace(coalesce(qual, ''), chr(10), ' ')
             || E'\\t' || replace(coalesce(with_check, ''), chr(10), ' ')
      from pg_policies
     where schemaname = 'public' and tablename = '${tabela}' and permissive = 'PERMISSIVE';
  `)) {
    const [cmd, usando, check] = linha.split("\t");
    if (!cmd) continue;
    mapa[cmd] = { usando: usando ?? "", check: check ?? "" };
  }
  CATALOGO.set(tabela, mapa);
  return mapa;
}

function decisao(tabela: string, cmd: string): string {
  const p = policiesVivas(tabela)[cmd];
  if (!p) throw new Error(`${tabela}: policy de ${cmd} não existe`);
  return cmd === "INSERT" ? p.check : p.usando;
}

/**
 * A escrita de antes, por tabela — a MESMA expressão no USING e no WITH CHECK do
 * `for all` que saiu (nas cinco é `texto único`, não duas pontas diferentes).
 */
const ESCRITA_ANTIGA: Record<string, string> = {
  crm_pipelines:
    "public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'manager'))",
  crm_stages:
    "public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'manager'))",
  crm_tasks:
    "public.fn_is_platform_admin_full() or ((organization_id in (select public.fn_user_org_ids())) and public.fn_role_at_least(organization_id, 'agent') and (public.fn_role_at_least(organization_id, 'manager') or public.fn_can_view_task(organization_id, assigned_to, created_by) or public.fn_colegas_podem_mexer_na_agenda(organization_id)))",
  crm_proposal_items:
    "organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'agent') and exists (select 1 from public.crm_proposals p where p.id = crm_proposal_items.proposal_id and p.organization_id = crm_proposal_items.organization_id and p.status = 'rascunho')",
  crm_lead_attachments:
    "organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'agent') and exists (select 1 from public.crm_leads l where l.id = crm_lead_attachments.lead_id and l.organization_id = crm_lead_attachments.organization_id)",
};

/** A leitura de antes — a policy de SELECT não foi tocada em nenhuma das cinco. */
const LEITURA_ANTIGA: Record<string, string> = {
  crm_pipelines: "(organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin()",
  crm_stages: "(organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin()",
  crm_tasks:
    "public.fn_can_view_task(organization_id, assigned_to, created_by) or (organization_id in (select public.fn_user_org_ids()) and public.fn_colegas_podem_mexer_na_agenda(organization_id))",
  crm_proposal_items: "(organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin()",
  crm_lead_attachments:
    "organization_id in (select public.fn_user_org_ids()) and exists (select 1 from public.crm_leads l where l.id = crm_lead_attachments.lead_id and l.organization_id = crm_lead_attachments.organization_id)",
};

/**
 * Os cinco pares (tabela, base do nome) da fatia. `as const` é o conserto do
 * vermelho do #5454: sem ele o literal é `string[][]`, e desestruturar índice
 * de `string[]` com `noUncheckedIndexedAccess` dá `string | undefined` — que
 * não cabe em `tabela: string`. Tupla de tamanho fixo não tem índice "talvez
 * ausente", então a desestruturação continua `string`. O vitest não vê isto
 * (não typecheca); quem viu foi o `pnpm typecheck` do verify-parte (9).
 */
const PARES_DA_FATIA = [
  ["crm_pipelines", "crm_pipelines_manager"],
  ["crm_stages", "crm_stages_manager"],
  ["crm_tasks", "crm_tasks"],
  ["crm_proposal_items", "crm_proposal_items"],
  ["crm_lead_attachments", "tenant_isolation_crm_lead_attachments"],
] as const;

const FATIA: ReadonlyArray<{
  tabela: string;
  nomes: { update: string; insert: string; delete: string };
}> = PARES_DA_FATIA.map(([tabela, base]) => ({
  tabela,
  nomes: { update: `${base}_write`, insert: `${base}_insert`, delete: `${base}_delete` },
}));

/**
 * Compara, sobre as linhas SEMEADAS de cada tabela, o que as policies VIVAS
 * decidem e o que as duas de antes decidiam — COMANDO a COMANDO, com a mesma
 * divisão do `for all` (INSERT pelo WITH CHECK, UPDATE por USING+CHECK, DELETE
 * pelo USING). Roda como `postgres` de propósito: a expressão é avaliada, não a
 * RLS das tabelas-filhas do `exists` (ver o cabeçalho).
 */
function divergenciasDeAlcance(): string[] {
  const ruins: string[] = [];
  for (const { tabela } of FATIA) {
    const vivas = policiesVivas(tabela);
    const antiga = ESCRITA_ANTIGA[tabela];
    if (vivas.ALL) ruins.push(`${tabela}: ainda tem policy para ALL`);
    for (const cmd of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
      if (!vivas[cmd]) ruins.push(`${tabela}: sem policy de ${cmd}`);
    }
    const leitura = decisao(tabela, "SELECT");
    const ins = decisao(tabela, "INSERT");
    const updViva = vivas.UPDATE;
    const upd = updViva ? `(${updViva.usando}) and (${updViva.check})` : "false";
    const del = decisao(tabela, "DELETE");
    // Um processo por PAPEL: cada `do` troca o JWT da sessão e cada linha
    // semeada devolve leitura + os três comandos, para o diff nomear quem divergiu.
    const consulta = (usuario: string) => `
      do $$ begin perform set_config('request.jwt.claims', '{"sub":"${usuario}"}', false); end $$;
      select '${usuario}|' || id::text
        || '|' || (${leitura})::int || '|' || ((${LEITURA_ANTIGA[tabela]}))::int
        || '|' || (${ins})::int || '|' || ((${antiga}))::int
        || '|' || (${upd})::int || '|' || (((${antiga})) and ((${antiga})))::int
        || '|' || (${del})::int || '|' || ((${antiga}))::int
        from public.${tabela};`;
    const linhas = dados(PAPEIS.map(consulta).join("\n"));
    if (linhas.length === 0) ruins.push(`${tabela}: nenhuma linha semeada (instrumento cego)`);
    for (const linha of linhas) {
      const [usuario, id, lv, la, i2, ia, u2, ua, d2, da] = linha.split("|");
      if (lv !== la) ruins.push(`${tabela} ${usuario} ${id}: SELECT vê ${lv}, antes via ${la}`);
      for (const [cmd, valor, antes] of [["INSERT", i2, ia], ["UPDATE", u2, ua], ["DELETE", d2, da]] as const) {
        if (valor !== antes) ruins.push(`${tabela} ${usuario} ${id} ${cmd}: ${valor} != ${antes}`);
      }
    }
  }
  return ruins;
}

/** Chamadas a um helper contadas pelo coletor — sem relógio no meio. */
function chamadasAposRodar(userId: string, consulta: string, funcao = "fn_is_platform_admin_full"): number {
  dados(`
    set track_functions = 'all';
    select pg_stat_reset_single_function_counters(p.oid)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.proname = '${funcao}' and n.nspname = 'public';
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${consulta}
  `);
  let maior = 0;
  for (let i = 0; i < 10; i++) {
    maior = Math.max(
      maior,
      Number(noBanco(`select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = '${funcao}';`)),
    );
    if (maior > 0) break;
  }
  return maior;
}

describe("9620 — a leitura do bloco do CRM não paga a regra de escrita", () => {
  it("nenhuma das 5 tem policy para ALL, e a escrita é insert/update/delete", () => {
    const ruins: string[] = [];
    for (const { tabela, nomes } of FATIA) {
      if (policiesVivas(tabela).ALL) ruins.push(`${tabela}: ALL`);
      for (const [cmd, nome] of [["INSERT", nomes.insert], ["UPDATE", nomes.update], ["DELETE", nomes.delete]] as const) {
        const n = noBanco(
          `select count(*) from pg_policies where schemaname = 'public' and tablename = '${tabela}'
             and policyname = '${nome}' and cmd = '${cmd}';`,
        );
        if (n !== "1") ruins.push(`${tabela}: ${nome} cmd=${cmd} -> ${n}`);
      }
      for (const cmd of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        if (!policiesVivas(tabela)[cmd]) ruins.push(`${tabela}: sem policy de ${cmd}`);
      }
    }
    expect(ruins).toEqual([]);
  });

  it("o plano da contagem, lido de fora da organização, não chama o helper da escrita", () => {
    for (const { tabela } of FATIA) {
      const plano = comoUsuario(
        ADMIN_B,
        `explain (costs off, verbose) select count(*) from public.${tabela} where organization_id = '${ORG_A}';`,
      ).join("\n");
      expect(plano, `${tabela}: plano sem RLS (controle positivo)`).toMatch(/fn_user_org_ids|fn_role_at_least|fn_can_view_task/);
      // `crm_proposal_items` e `crm_lead_attachments` não têm `_full` na escrita
      // (nunca tiveram); nas outras três o termo de plataforma da escrita sai do plano.
      // Guarda explícita em vez de `!`: tabela sem a escrita de antes declarada é
      // teste quebrado, não "não tem `_full`" — e o Record é indexado por string.
      const escritaAntiga = ESCRITA_ANTIGA[tabela];
      if (!escritaAntiga) throw new Error(`${tabela}: sem escrita de antes em ESCRITA_ANTIGA`);
      if (escritaAntiga.includes("fn_is_platform_admin_full")) {
        expect(plano, `${tabela}: a leitura ainda paga o _full da escrita`).not.toContain("fn_is_platform_admin_full");
      }
    }
  });

  it("alcance igual: para todo papel, cada linha e cada comando decide como antes", () => {
    expect(divergenciasDeAlcance()).toEqual([]);
  }, 120_000);

  it("a CONTAGEM de chamadas ao helper da escrita é zero na leitura (300 linhas, sem cronômetro)", () => {
    // De DENTRO da organização o `OR` da leitura curto-circuita; quem paga o termo
    // de escrita é quem lê de FORA — a policy de leitura já disse não e o `for all`
    // ainda obriga a avaliar a regra de escrita, linha a linha, para 0 resultados.
    expect(
      chamadasAposRodar(ADMIN_B, `select count(*) from public.crm_pipelines where organization_id = '${ORG_A}';`),
    ).toBe(0);
  });

  it("SABOTAGEM: devolvida a for all, o contador acusa uma chamada por linha", () => {
    // A `for all` de volta, numa transação, medida pelo MESMO instrumento do caso
    // anterior — um zero por instrumento quebrado não passaria aqui. A sonda é
    // `crm_pipelines` lida de FORA da organização: a leitura é `org OR plataforma`,
    // a escrita `_full OR (org AND manager)`, então não há absorção possível.
    const ddl = `
      begin;
      drop policy if exists crm_pipelines_manager_write on public.crm_pipelines;
      create policy crm_pipelines_manager_write on public.crm_pipelines
        for all using (
          public.fn_is_platform_admin_full()
            or ((organization_id in (select public.fn_user_org_ids()))
                and public.fn_role_at_least(organization_id, 'manager'))
        ) with check (
          public.fn_is_platform_admin_full()
            or ((organization_id in (select public.fn_user_org_ids()))
                and public.fn_role_at_least(organization_id, 'manager'))
        );
      set track_functions = 'all';
      select pg_stat_reset_single_function_counters(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'fn_is_platform_admin_full' and n.nspname = 'public';
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${ADMIN_B}"}', false);
      select 'L:' || count(*) from public.crm_pipelines where organization_id = '${ORG_A}';
      select 'X:' || pg_stat_get_xact_function_calls(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'fn_is_platform_admin_full' and n.nspname = 'public';
      rollback;`;
    const saida = dados(ddl);
    // Nenhuma linha visível (a sonda é de fora), mas as 300 foram qualificadas.
    expect(saida.find((l) => l.startsWith("L:"))).toBe("L:0");
    const naTransacao = Number(saida.find((l) => l.startsWith("X:"))?.slice(2) ?? 0);
    let coletor = 0;
    for (let i = 0; i < 10; i++) {
      coletor = Math.max(
        coletor,
        Number(noBanco(`select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = 'fn_is_platform_admin_full';`)),
      );
      if (coletor > 0) break;
    }
    expect(
      Math.max(naTransacao, coletor),
      `chamadas por linha com a for all de volta (xact=${naTransacao}, coletor=${coletor})`,
    ).toBeGreaterThanOrEqual(LINHAS);
  });
});
