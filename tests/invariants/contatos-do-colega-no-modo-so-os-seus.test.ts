import { beforeAll, describe, expect, it } from "vitest";

import { countAs, lastLine, sql } from "./gov-helpers";

/**
 * Chamadas a um helper, contadas pelo coletor (`track_functions`), sem relógio
 * no meio — a mesma técnica de
 * `contatos-leitura-nao-avalia-a-regra-de-escrita.test.ts`.
 */
function chamadasDe(userId: string, consulta: string, funcao: string): number {
  sql(`
    select pg_stat_reset_single_function_counters(p.oid)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.proname = '${funcao}' and n.nspname = 'public';
    set track_functions = 'all';
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${consulta}
  `);
  let maior = 0;
  for (let i = 0; i < 10; i++) {
    maior = Math.max(
      maior,
      Number(lastLine(sql(`select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = '${funcao}';`))),
    );
    if (maior > 0) break;
  }
  return maior;
}

/**
 * #4381 — a opção "esconder também os contatos de outros vendedores" no modo
 * "Só os seus".
 *
 * ═══ O atrito medido ═══
 *
 * Com `visibility_mode = 'own'`, conversas e negócios já respeitam o modo, mas
 * `tenant_isolation_contacts_read` recorta `contacts` por ORGANIZAÇÃO — o
 * Atendente continua vendo a ficha do cliente que está na carteira do colega.
 * A issue pede uma OPÇÃO que o admin liga (desligada de fábrica); ligada e no
 * modo "Só os seus", a leitura de contatos passa a esconder os que já são de
 * outro vendedor.
 *
 * ═══ O que conta como "contato do vendedor" ═══
 *
 * O contato é visível para o Atendente quando ele é o criador
 * (`contacts.created_by_user_id`), ou quando ele é responsável por algum
 * negócio (`crm_leads.owner_user_id`) ou conversa (`conversations.assigned_to_user_id`)
 * daquele contato, ou quando o tem na carteira (`contacts.carteira_user_id`). Contato SEM dono nenhum — chegou pelo WhatsApp/importação e
 * ninguém o assumiu — continua visível: a opção esconde "os de outros
 * vendedores", não a fila que ainda não é de ninguém.
 *
 * ═══ Por que os controles são metade do teste ═══
 *
 * Sem o caso do colega este arquivo fica verde sobre o produto que a issue
 * descreve. Sem os controles (opção desligada, outro modo, gestor, outra
 * organização e o contato criado pelo próprio Atendente — #3479), ele fica
 * verde sobre um produto que esconde contato de quem não deveria esconder.
 */

const ORG = "d4381000-0000-4000-8000-000000000001";
const ORG_SEM_OPCAO = "d4381000-0000-4000-8000-000000000002";
const ORG_TODOS = "d4381000-0000-4000-8000-000000000003";
const ORG_SEM_DONO = "d4381000-0000-4000-8000-000000000004";
const OUTRA_ORG = "d4381000-0000-4000-8000-000000000005";

const AGENTE_A = "d4381000-1111-4000-8000-000000000001";
const AGENTE_B = "d4381000-1111-4000-8000-000000000002";
const GESTOR = "d4381000-1111-4000-8000-000000000003";

const SESSAO = "d4381000-2222-4000-8000-000000000001";
const SESSAO_SEM_OPCAO = "d4381000-2222-4000-8000-000000000002";
const SESSAO_TODOS = "d4381000-2222-4000-8000-000000000003";
const SESSAO_SEM_DONO = "d4381000-2222-4000-8000-000000000004";
const SESSAO_OUTRA = "d4381000-2222-4000-8000-000000000005";

const PIPELINE = "d4381000-5555-4000-8000-000000000001";
const STAGE = "d4381000-5555-4000-8000-000000000002";

const CONTATO = {
  criadoPeloA: "d4381000-3333-4000-8000-000000000001",
  conversaDoB: "d4381000-3333-4000-8000-000000000002",
  conversaDoA: "d4381000-3333-4000-8000-000000000003",
  criadoPeloB: "d4381000-3333-4000-8000-000000000004",
  semDono: "d4381000-3333-4000-8000-000000000005",
  negocioDoA: "d4381000-3333-4000-8000-000000000006",
  negocioDoB: "d4381000-3333-4000-8000-000000000007",
  compartilhado: "d4381000-3333-4000-8000-000000000008",
  opcaoDesligada: "d4381000-3333-4000-8000-000000000009",
  modoTodos: "d4381000-3333-4000-8000-00000000000a",
  semDonoNaOrg: "d4381000-3333-4000-8000-00000000000b",
  outraOrg: "d4381000-3333-4000-8000-00000000000c",
  carteiraDoB: "d4381000-3333-4000-8000-00000000000d",
  carteiraDoACriadoPeloGestor: "d4381000-3333-4000-8000-00000000000e",
} as const;

/** Visíveis para o AGENTE A na ORG com a opção LIGADA no modo "Só os seus". */
const VISIVEIS_DO_A = [
  CONTATO.criadoPeloA,
  CONTATO.conversaDoA,
  CONTATO.semDono,
  CONTATO.negocioDoA,
  CONTATO.compartilhado,
  CONTATO.carteiraDoACriadoPeloGestor,
];

const conv = (id: string, org: string, contato: string, sessao: string, dono: string | null) =>
  `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assigned_at)
     values ('${id}', '${org}', '${contato}', '${sessao}', ${dono ? "'claimed'" : "'open'"}, ${dono ? `'${dono}'` : "null"}, ${dono ? "now()" : "null"})`;

const lead = (org: string, pipeline: string, stage: string, contato: string, dono: string) =>
  `insert into public.crm_leads (organization_id, pipeline_id, stage_id, contact_id, title, owner_user_id, assigned_at)
     values ('${org}', '${pipeline}', '${stage}', '${contato}', 'Negócio do contato', '${dono}', now())`;

beforeAll(() => {
  const users: Array<[string, string]> = [
    [AGENTE_A, "contatos4381-a"],
    [AGENTE_B, "contatos4381-b"],
    [GESTOR, "contatos4381-gestor"],
  ];
  const memberships: Array<[string, string, string]> = [
    [AGENTE_A, ORG, "agent"],
    [AGENTE_B, ORG, "agent"],
    [GESTOR, ORG, "manager"],
    [AGENTE_A, ORG_SEM_OPCAO, "agent"],
    [AGENTE_A, ORG_TODOS, "agent"],
    [AGENTE_A, ORG_SEM_DONO, "agent"],
    // AGENTE_A NÃO é membro de OUTRA_ORG de propósito: o filtro de tenant
    // continua valendo com a opção ligada.
  ];

  sql(`
    ${users
      .map(([id, email]) => `insert into auth.users (id, email) values ('${id}', '${email}@invariant.test') on conflict do nothing;`)
      .join("\n")}

    insert into public.organizations (id, slug, legal_name, display_name, settings)
      values
        ('${ORG}', 'contatos-4381', 'Contatos 4381', 'Contatos 4381',
          jsonb_build_object(
            'visibility_mode', 'own',
            'crm', jsonb_build_object('esconder_contatos_de_outros_vendedores', true))),
        ('${ORG_SEM_OPCAO}', 'contatos-4381-sem', 'Contatos 4381 Sem', 'Contatos 4381 Sem',
          jsonb_build_object(
            'visibility_mode', 'own',
            'crm', jsonb_build_object('esconder_contatos_de_outros_vendedores', false))),
        ('${ORG_TODOS}', 'contatos-4381-todos', 'Contatos 4381 Todos', 'Contatos 4381 Todos',
          jsonb_build_object(
            'visibility_mode', 'all',
            'crm', jsonb_build_object('esconder_contatos_de_outros_vendedores', true))),
        ('${ORG_SEM_DONO}', 'contatos-4381-fila', 'Contatos 4381 Fila', 'Contatos 4381 Fila',
          jsonb_build_object(
            'visibility_mode', 'own_and_unassigned',
            'crm', jsonb_build_object('esconder_contatos_de_outros_vendedores', true))),
        ('${OUTRA_ORG}', 'contatos-4381-outra', 'Contatos 4381 Outra', 'Contatos 4381 Outra',
          jsonb_build_object(
            'visibility_mode', 'own',
            'crm', jsonb_build_object('esconder_contatos_de_outros_vendedores', true)))
      on conflict do nothing;

    ${memberships
      .map(
        ([id, org, role]) =>
          `insert into public.user_organizations (user_id, organization_id, role, accepted_at)
             values ('${id}', '${org}', '${role}', now()) on conflict do nothing;`,
      )
      .join("\n")}

    do $s$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values
          ('${SESSAO}', '${ORG}', 'contatos-4381', '\\x00'::bytea),
          ('${SESSAO_SEM_OPCAO}', '${ORG_SEM_OPCAO}', 'contatos-4381-sem', '\\x00'::bytea),
          ('${SESSAO_TODOS}', '${ORG_TODOS}', 'contatos-4381-todos', '\\x00'::bytea),
          ('${SESSAO_SEM_DONO}', '${ORG_SEM_DONO}', 'contatos-4381-fila', '\\x00'::bytea),
          ('${SESSAO_OUTRA}', '${OUTRA_ORG}', 'contatos-4381-outra', '\\x00'::bytea);
    exception when unique_violation then null; end $s$;

    insert into public.contacts (id, organization_id, display_name, created_by_user_id)
      values
        ('${CONTATO.criadoPeloA}', '${ORG}', 'Criado pelo A', '${AGENTE_A}'),
        ('${CONTATO.conversaDoB}', '${ORG}', 'Conversa do B', null),
        ('${CONTATO.conversaDoA}', '${ORG}', 'Conversa do A', null),
        ('${CONTATO.criadoPeloB}', '${ORG}', 'Criado pelo B', '${AGENTE_B}'),
        ('${CONTATO.semDono}', '${ORG}', 'Sem dono', null),
        ('${CONTATO.negocioDoA}', '${ORG}', 'Negócio do A', null),
        ('${CONTATO.negocioDoB}', '${ORG}', 'Negócio do B', null),
        ('${CONTATO.compartilhado}', '${ORG}', 'Compartilhado', null),
        ('${CONTATO.carteiraDoB}', '${ORG}', 'Carteira do B', null),
        ('${CONTATO.carteiraDoACriadoPeloGestor}', '${ORG}', 'Carteira do A, criado pelo gestor', '${GESTOR}'),
        ('${CONTATO.opcaoDesligada}', '${ORG_SEM_OPCAO}', 'Opção desligada', null),
        ('${CONTATO.modoTodos}', '${ORG_TODOS}', 'Modo todos', null),
        ('${CONTATO.semDonoNaOrg}', '${ORG_SEM_DONO}', 'Sem dono na fila', null),
        ('${CONTATO.outraOrg}', '${OUTRA_ORG}', 'Outra organização', null)
      on conflict do nothing;

    select public.fn_definir_carteira_do_cliente('${ORG}', '${GESTOR}', '${CONTATO.carteiraDoB}', '${AGENTE_B}', 'manual');
    select public.fn_definir_carteira_do_cliente('${ORG}', '${GESTOR}', '${CONTATO.carteiraDoACriadoPeloGestor}', '${AGENTE_A}', 'manual');

    insert into public.crm_pipelines (id, organization_id, name, slug)
      values ('${PIPELINE}', '${ORG}', 'Contatos 4381', 'contatos-4381')
      on conflict do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${STAGE}', '${ORG}', '${PIPELINE}', 'Novo', 'novo', 1000)
      on conflict do nothing;

    ${conv("d4381000-4444-4000-8000-000000000001", ORG, CONTATO.conversaDoB, SESSAO, AGENTE_B)};
    ${conv("d4381000-4444-4000-8000-000000000002", ORG, CONTATO.conversaDoA, SESSAO, AGENTE_A)};
    ${conv("d4381000-4444-4000-8000-000000000003", ORG, CONTATO.criadoPeloA, SESSAO, null)};
    ${conv("d4381000-4444-4000-8000-000000000004", ORG, CONTATO.semDono, SESSAO, null)};
    ${conv("d4381000-4444-4000-8000-000000000005", ORG, CONTATO.compartilhado, SESSAO, AGENTE_B)};
    ${conv("d4381000-4444-4000-8000-000000000006", ORG, CONTATO.negocioDoB, SESSAO, null)};
    ${conv("d4381000-4444-4000-8000-000000000007", ORG_SEM_OPCAO, CONTATO.opcaoDesligada, SESSAO_SEM_OPCAO, AGENTE_B)};
    ${conv("d4381000-4444-4000-8000-000000000008", ORG_TODOS, CONTATO.modoTodos, SESSAO_TODOS, AGENTE_B)};
    ${conv("d4381000-4444-4000-8000-000000000009", ORG_SEM_DONO, CONTATO.semDonoNaOrg, SESSAO_SEM_DONO, AGENTE_B)};
    ${conv("d4381000-4444-4000-8000-00000000000a", OUTRA_ORG, CONTATO.outraOrg, SESSAO_OUTRA, AGENTE_B)};

    ${lead(ORG, PIPELINE, STAGE, CONTATO.negocioDoA, AGENTE_A)};
    ${lead(ORG, PIPELINE, STAGE, CONTATO.negocioDoB, AGENTE_B)};
    ${lead(ORG, PIPELINE, STAGE, CONTATO.compartilhado, AGENTE_A)};
  `);
});

function veContatos(userId: string, org: string): string[] {
  const out = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    select id from public.contacts where organization_id = '${org}' order by id;
  `);
  // `psql -tA` imprime o "SET" do papel e o retorno de `set_config` antes das
  // linhas da consulta; só as linhas que são UUID são contatos.
  const ids = out.split("\n").filter((linha) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(linha));
  return ids;
}

function totalDeContatos(org: string): number {
  return Number(
    sql(`select count(*) from public.contacts where organization_id = '${org}';`),
  );
}

describe("#4381 — no modo \"Só os seus\", a opção esconde os contatos de outros vendedores", () => {
  it("⭐ com a opção ligada, o Atendente vê os SEUS contatos e os sem dono — e NÃO os do colega", () => {
    const vistos = veContatos(AGENTE_A, ORG);
    expect(
      vistos,
      "contato de outro vendedor continuou visível: a opção ligada não recortou a leitura de contacts",
    ).toEqual([...VISIVEIS_DO_A].sort());
    // Total da organização: 10 fichas. O recorte tem de ser visível na contagem,
    // não só na lista: 6 de 10.
    expect(totalDeContatos(ORG), "o palco tem de ter fichas do colega para o recorte valer").toBe(10);
    expect(vistos).toHaveLength(6);
  });

  it("o contato criado pelo próprio Atendente continua visível (#3479 não volta)", () => {
    expect(veContatos(AGENTE_A, ORG)).toContain(CONTATO.criadoPeloA);
  });

  it("o colega vê os contatos DELE e os sem dono, não os do Atendente", () => {
    const vistos = veContatos(AGENTE_B, ORG);
    expect(vistos).toEqual(
      [
        CONTATO.conversaDoB,
        CONTATO.criadoPeloB,
        CONTATO.negocioDoB,
        CONTATO.compartilhado,
        CONTATO.semDono,
        CONTATO.carteiraDoB,
      ].sort(),
    );
  });

  it("contato na carteira, sem negócio nem conversa, é de quem o tem na carteira", () => {
    const doA = veContatos(AGENTE_A, ORG);
    const doB = veContatos(AGENTE_B, ORG);
    expect(doB).toContain(CONTATO.carteiraDoB);
    expect(doA).not.toContain(CONTATO.carteiraDoB);
    expect(doA).toContain(CONTATO.carteiraDoACriadoPeloGestor);
    expect(doB).not.toContain(CONTATO.carteiraDoACriadoPeloGestor);
  });

  it("o contato com negócio de um e conversa de outro fica visível para os DOIS", () => {
    const doA = veContatos(AGENTE_A, ORG);
    const doB = veContatos(AGENTE_B, ORG);
    expect(doA).toContain(CONTATO.compartilhado);
    expect(doB).toContain(CONTATO.compartilhado);
  });

  it("controle: com a opção DESLIGADA, a lista volta a ser da organização inteira", () => {
    expect(veContatos(AGENTE_A, ORG_SEM_OPCAO)).toEqual([CONTATO.opcaoDesligada]);
  });

  it("controle: fora do modo \"Só os seus\", a opção não recorta nada", () => {
    expect(veContatos(AGENTE_A, ORG_TODOS)).toEqual([CONTATO.modoTodos]);
    expect(veContatos(AGENTE_A, ORG_SEM_DONO)).toEqual([CONTATO.semDonoNaOrg]);
  });

  it("controle: gestor continua vendo a organização inteira", () => {
    expect(countAs(GESTOR, `select count(*) from public.contacts where organization_id = '${ORG}'`)).toBe(10);
  });

  it("controle: organização alheia continua fora, mesmo com a opção ligada", () => {
    expect(veContatos(AGENTE_A, OUTRA_ORG)).toEqual([]);
  });

  it("controle: desligar a opção na organização restaura a leitura por organização", () => {
    sql(`update public.organizations
            set settings = jsonb_set(settings, '{crm,esconder_contatos_de_outros_vendedores}', 'false'::jsonb)
          where id = '${ORG}';`);
    try {
      expect(veContatos(AGENTE_A, ORG)).toHaveLength(10);
    } finally {
      sql(`update public.organizations
              set settings = jsonb_set(settings, '{crm,esconder_contatos_de_outros_vendedores}', 'true'::jsonb)
            where id = '${ORG}';`);
    }
  });

  it("⭐ 300 contatos não viram 300 idas ao banco: o escopo é resolvido UMA vez por consulta", () => {
    // O custo que este caso existe para impedir: a primeira versão da 9696 pôs a
    // regra numa função que recebia as colunas da ROW e a policy virou
    // `using (fn(organization_id, id, created_by))` — correta no alcance, cara no
    // caminho: 300 chamadas para 300 linhas, em TODO papel, inclusive na
    // instalação que nunca vai marcar a caixa. Medido com o coletor de funções
    // (sem relógio): é a mesma régua dos casos de "leitura não paga a escrita".
    sql(`insert into public.contacts (organization_id, display_name)
         select '${ORG_SEM_OPCAO}', 'fila ' || g from generate_series(1, 300) g;`);

    const consulta = `select count(*) from public.contacts where organization_id = '${ORG_SEM_OPCAO}';`;
    expect(countAs(AGENTE_A, consulta)).toBeGreaterThan(300);

    // Opção DESLIGADA — o padrão de toda instalação que já existe: o escopo é
    // consultado um punhado de vezes por DISJUNÇÃO da policy (quatro: plataforma,
    // empresa toda, criador da ficha e o ramo do recorte), nunca uma vez por
    // linha. A régua que importa é a INVARIÂNCIA: a mesma consulta sobre 1
    // contato e sobre 300 custa exatamente o mesmo número de chamadas. O teto
    // absoluto é 6 só para não virar consulta de graça; o defeito original
    // (300 chamadas para 300 linhas) estoura qualquer teto por três ordens.
    // A invariância é medida sobre a MESMA organização e o MESMO estado da
    // opção: uma linha só, depois as 300.
    const pequena = `select count(*) from public.contacts where organization_id = '${ORG_SEM_OPCAO}' and display_name = 'fila 1';`;
    expect(countAs(AGENTE_A, pequena)).toBe(1);
    const chamadasPequena = chamadasDe(AGENTE_A, pequena, "fn_user_role_in_org");
    const chamadasGrande = chamadasDe(AGENTE_A, consulta, "fn_user_role_in_org");
    // Controle positivo do coletor: com zero dos dois lados a igualdade abaixo
    // passaria com o instrumento morto.
    expect(chamadasPequena).toBeGreaterThan(0);
    expect(chamadasGrande).toBe(chamadasPequena);
    expect(chamadasGrande).toBeLessThanOrEqual(6);
    expect(chamadasDe(AGENTE_A, consulta, "fn_contact_scope")).toBeLessThanOrEqual(3);

    // O ramo do recorte só paga quando ele está LIGADO: com a opção desligada a
    // função por contato não é chamada nenhuma vez, nem uma para 300 linhas.
    expect(
      chamadasDe(AGENTE_A, consulta, "fn_contact_visivel_por_dono"),
    ).toBe(0);
    // Controle positivo do zero acima: com a opção LIGADA a mesma função é
    // chamada — o zero é do desenho, não de um coletor que não contou.
    expect(
      chamadasDe(AGENTE_A, `select count(*) from public.contacts where organization_id = '${ORG}';`, "fn_contact_visivel_por_dono"),
    ).toBeGreaterThan(0);

    // A função por linha da primeira versão não sobrevive: nada a chamar 300 vezes.
    expect(
      lastLine(sql(`select coalesce(to_regprocedure('public.fn_can_view_contact(uuid,uuid,uuid)')::text, 'ausente');`)),
    ).toBe("ausente");
  });
});
