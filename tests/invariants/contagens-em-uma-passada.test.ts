/**
 * #4325, causa 1 — a passada única devolve os MESMOS números, e a RLS continua
 * valendo.
 *
 * ─── O que este arquivo mede ─────────────────────────────────────────────────
 * No Postgres de verdade (`pnpm test:db`), seis combinações de filtro em que a
 * função `public.fn_inbox_contagens` e as consultas ANTIGAS — escritas aqui por
 * extenso, com os mesmos predicados que a rota montava — são executadas lado a
 * lado. Se um número divergir, o teste diz qual aba e em que combinação.
 *
 * A comparação roda sob `set role authenticated` com `request.jwt.claims`: é o
 * caminho do `auth.uid()` que as policies usam, e é o que prova que
 * `security invoker` não virou `definer` no caminho.
 *
 * ─── Por que a régua antiga está escrita à mão ───────────────────────────────
 * Porque o alvo é justamente "o número não muda". Uma régua que chamasse a
 * função para conferir consigo mesma não provaria nada.
 */
import { spawnSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const ORG = "eeee0000-0000-4000-8000-000000000001";
const ORG_B = "eeee0000-0000-4000-8000-000000000002";
const AGENTE = "eeee0000-1111-4000-8000-000000000001";
const COLEGA = "eeee0000-1111-4000-8000-000000000002";
const GERENTE = "eeee0000-1111-4000-8000-000000000003";
const FORASTEIRO = "eeee0000-1111-4000-8000-000000000004";

const SESSAO = "eeee0000-2222-4000-8000-000000000001";
const SESSAO_DESATIVADA = "eeee0000-2222-4000-8000-000000000002";
const SESSAO_B = "eeee0000-2222-4000-8000-000000000003";

const SETOR_1 = "eeee0000-3333-4000-8000-000000000001";
const SETOR_2 = "eeee0000-3333-4000-8000-000000000002";

const CONTATO_1 = "eeee0000-4444-4000-8000-000000000001";
const CONTATO_2 = "eeee0000-4444-4000-8000-000000000002";
const CONTATO_3 = "eeee0000-4444-4000-8000-000000000003";
const CONTATO_4 = "eeee0000-4444-4000-8000-000000000004";
const CONTATO_5 = "eeee0000-4444-4000-8000-000000000005";
const CONTATO_6 = "eeee0000-4444-4000-8000-000000000006";
/** Do AGENTE — é o pessoal que ele vê na aba "Pessoal". */
const PESSOAL_DO_AGENTE = "eeee0000-4444-4000-8000-000000000007";
/** Do COLEGA — o agente não pode ver nem contar. */
const PESSOAL_DO_COLEGA = "eeee0000-4444-4000-8000-000000000008";
const CONTATO_B = "eeee0000-4444-4000-8000-000000000009";
const CONTATO_B2 = "eeee0000-4444-4000-8000-00000000000a";

const CONV_PARTICIPADA = "eeee0000-6666-4000-8000-000000000001";

const TETO = 100;
const ENCERRADOS = "{closed,archived,resolved}";
const TERMINAIS = "{closed,archived}";

/**
 * O cenário, idempotente: 2 organizações, 2 filas, canal desativado, contato
 * pessoal de duas pessoas e conversas em todos os status que as abas separam —
 * mais 120 fechadas, para o teto das pastas ter o que provar.
 */
function semear(): void {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name, settings)
      values
        ('${ORG}', 'inv-inbox-1', 'Inv Inbox 1', 'Inv Inbox 1',
         '{"visibility_mode":"own_and_unassigned"}'::jsonb),
        ('${ORG_B}', 'inv-inbox-2', 'Inv Inbox 2', 'Inv Inbox 2',
         '{"visibility_mode":"own_and_unassigned"}'::jsonb)
      on conflict do nothing;

    insert into auth.users (id, email) values
      ('${AGENTE}', 'inbox-agente@invariant.test'),
      ('${COLEGA}', 'inbox-colega@invariant.test'),
      ('${GERENTE}', 'inbox-gerente@invariant.test'),
      ('${FORASTEIRO}', 'inbox-forasteiro@invariant.test')
      on conflict do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${AGENTE}', '${ORG}', 'agent', now()),
      ('${COLEGA}', '${ORG}', 'agent', now()),
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${FORASTEIRO}', '${ORG_B}', 'manager', now())
      on conflict do nothing;

    -- DO + exception: channel_sessions tem unique DEFERRABLE, que ON CONFLICT
    -- sem arbiter rejeita.
    do $inv$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, metadata)
        values
          ('${SESSAO}', '${ORG}', 'inv-inbox-1', '\\x00'::bytea, '{}'::jsonb),
          ('${SESSAO_DESATIVADA}', '${ORG}', 'inv-inbox-2', '\\x00'::bytea, '{"disabled":true}'::jsonb),
          ('${SESSAO_B}', '${ORG_B}', 'inv-inbox-3', '\\x00'::bytea, '{}'::jsonb);
    exception when unique_violation then null; end $inv$;

    insert into public.attendant_sectors (id, organization_id, name) values
      ('${SETOR_1}', '${ORG}', 'Inv Fila 1'),
      ('${SETOR_2}', '${ORG}', 'Inv Fila 2')
      on conflict do nothing;

    insert into public.contacts (id, organization_id, display_name, is_personal, personal_owner_user_id) values
      ('${CONTATO_1}', '${ORG}', 'Inv C1', false, null),
      ('${CONTATO_2}', '${ORG}', 'Inv C2', false, null),
      ('${CONTATO_3}', '${ORG}', 'Inv C3', false, null),
      ('${CONTATO_4}', '${ORG}', 'Inv C4', false, null),
      ('${CONTATO_5}', '${ORG}', 'Inv C5', false, null),
      ('${CONTATO_6}', '${ORG}', 'Inv C6', false, null),
      ('${PESSOAL_DO_AGENTE}', '${ORG}', 'Inv P1', true, '${AGENTE}'),
      ('${PESSOAL_DO_COLEGA}', '${ORG}', 'Inv P2', true, '${COLEGA}'),
      ('${CONTATO_B}', '${ORG_B}', 'Inv CB', false, null),
      ('${CONTATO_B2}', '${ORG_B}', 'Inv CB2', false, null)
      on conflict do nothing;

    -- As 120 fechadas que provam o teto precisam de contato próprio: um 1:1 por
    -- (organização, contato, sessão), migration 0027.
    insert into public.contacts (id, organization_id, display_name)
      select ('eeee0000-aaaa-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
             '${ORG}', 'Inv Bulk ' || i
        from generate_series(1, 120) i
      on conflict do nothing;

    insert into public.conversations
      (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, sector_id, unread_count_for_assignee)
      values
        ('eeee0000-6666-4000-8000-000000000001', '${ORG}', '${CONTATO_1}', '${SESSAO}', 'open', null, '${SETOR_1}', 0),
        ('eeee0000-6666-4000-8000-000000000002', '${ORG}', '${CONTATO_2}', '${SESSAO}', 'pending', null, '${SETOR_2}', 0),
        ('eeee0000-6666-4000-8000-000000000003', '${ORG}', '${CONTATO_3}', '${SESSAO}', 'ai_handling', null, null, 0),
        ('eeee0000-6666-4000-8000-000000000004', '${ORG}', '${CONTATO_4}', '${SESSAO}', 'open', '${AGENTE}', null, 0),
        ('eeee0000-6666-4000-8000-000000000005', '${ORG}', '${CONTATO_5}', '${SESSAO}', 'closed', '${COLEGA}', null, 0),
        ('eeee0000-6666-4000-8000-000000000006', '${ORG}', '${CONTATO_6}', '${SESSAO}', 'archived', null, null, 0),
        ('eeee0000-6666-4000-8000-000000000007', '${ORG}', '${CONTATO_1}', '${SESSAO_DESATIVADA}', 'closed', null, null, 0),
        ('eeee0000-6666-4000-8000-000000000008', '${ORG}', '${CONTATO_2}', '${SESSAO_DESATIVADA}', 'open', null, null, 0),
        ('eeee0000-6666-4000-8000-000000000009', '${ORG}', '${PESSOAL_DO_AGENTE}', '${SESSAO}', 'open', null, null, 0),
        ('eeee0000-6666-4000-8000-00000000000a', '${ORG}', '${PESSOAL_DO_COLEGA}', '${SESSAO}', 'open', null, null, 0),
        ('eeee0000-6666-4000-8000-00000000000b', '${ORG}', '${CONTATO_3}', '${SESSAO_DESATIVADA}', 'open', '${AGENTE}', null, 3),
        ('eeee0000-6666-4000-8000-00000000000c', '${ORG}', '${CONTATO_4}', '${SESSAO_DESATIVADA}', 'pending', null, '${SETOR_1}', 0),
        ('eeee0000-8888-4000-8000-000000000001', '${ORG_B}', '${CONTATO_B}', '${SESSAO_B}', 'open', null, null, 0),
        ('eeee0000-8888-4000-8000-000000000002', '${ORG_B}', '${CONTATO_B2}', '${SESSAO_B}', 'archived', null, null, 0)
      on conflict do nothing;

    insert into public.conversations
      (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id)
      select ('eeee0000-7777-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
             '${ORG}',
             ('eeee0000-aaaa-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
             '${SESSAO}', 'closed', '${AGENTE}'
        from generate_series(1, 120) i
      on conflict do nothing;

    insert into public.conversation_participants (organization_id, conversation_id, user_id)
      values ('${ORG}', '${CONV_PARTICIPADA}', '${AGENTE}')
      on conflict do nothing;

    -- O autoanalyze faz isto sozinho, em hora imprevisível, e muda o plano no
    -- meio do arquivo. Feito aqui, toda rodada mede o mesmo estado.
    analyze public.contacts;
    analyze public.conversations;
  `);
}

/**
 * Roda uma consulta como `authenticated` com as claims do usuário.
 *
 * `jit = off` porque a régua antiga são nove contagens num comando só: com a
 * estatística em dia, o custo estimado encosta em 500 mil, o Postgres passa a
 * compilar e otimizar ~1.800 funções, e uma comparação de 0,3 s vira 20 s. Aqui
 * se compara NÚMERO. O JIT da função do produto é medido à parte, no fim.
 */
function como(usuario: string | null, consulta: string): string {
  const papel = usuario
    ? `set role authenticated;\nselect set_config('request.jwt.claims', '{"sub":"${usuario}"}', false);`
    : "";
  return lastLine(sql(`set jit = off;\n${papel}\n${consulta}`));
}

interface Filtros {
  nome: string;
  usuario: string | null;
  org?: string;
  canal?: string;
  setor?: string;
  atendente?: string;
  naoLidas?: boolean;
  desativados?: string[];
  pessoais?: string[];
  visiveis?: string[];
  participadas?: string[];
  comandos?: string[];
  prefiltro?: boolean;
  teto?: number;
}

const lista = (valores: string[] | undefined, tipo: string) =>
  valores && valores.length > 0 ? `'{${valores.join(",")}}'::${tipo}[]` : `'{}'::${tipo}[]`;

/** A condição da aba, escrita como a rota montava — `.eq` por auxiliar. */
function whereVelho(
  f: Filtros,
  opcoes: { comSetor?: boolean; comAtendente?: boolean; excluirPessoal?: boolean } = {},
) {
  const partes = [`c.organization_id = '${f.org ?? ORG}'`];
  if (f.canal) partes.push(`c.channel_session_id = '${f.canal}'`);
  if (opcoes.comSetor !== false && f.setor) partes.push(`c.sector_id = '${f.setor}'`);
  if (opcoes.comAtendente !== false && f.atendente) {
    partes.push(`c.assigned_to_user_id = '${f.atendente}'`);
  }
  if (f.naoLidas) partes.push("c.unread_count_for_assignee > 0");
  if (f.desativados?.length) {
    partes.push(`not (c.channel_session_id = any(${lista(f.desativados, "uuid")}))`);
  }
  // Contrato 9765: o pessoal é decidido no banco pelo campo calculado, não por
  // lista de ids. As abas de trabalho excluem TODO pessoal (inclusive o próprio).
  if (opcoes.excluirPessoal !== false) {
    partes.push("not public.contato_pessoal(c)");
  }
  return partes.join(" and ");
}

/** O pré-filtro do comando (#4325, item 1), só quando vale. */
function preVelho(f: Filtros) {
  return f.prefiltro === false
    ? "true"
    : "c.assigned_to_user_id is null and c.status not in ('closed','archived','resolved')";
}

/** As seis contagens como a rota as pedia, uma consulta por aba. */
function contagensVelhas(f: Filtros): string {
  const b = whereVelho(f);
  const comandos = lista(f.comandos, "text");
  const usuario = f.usuario ?? AGENTE;
  const minha = f.participadas?.length
    ? `(c.assigned_to_user_id = '${usuario}' or c.id = any(${lista(f.participadas, "uuid")}))`
    : `c.assigned_to_user_id = '${usuario}'`;
  const semAtendente = whereVelho(f, { comAtendente: false });
  return `
    select
      (select count(*) from public.conversations c
        where ${b} and ${preVelho(f)} and public.comando_da_conversa(c) = any(${comandos})) as fila,
      (select count(*) from public.conversations c
        where ${b} and ${preVelho(f)} and public.comando_da_conversa(c) = 'automatico') as automatico,
      (select count(*) from public.conversations c
        where ${semAtendente} and ${minha} and c.status not in ('closed','archived')) as mine,
      (select count(*) from public.conversations c
        where ${b} and c.status <> 'archived') as all,
      (select least(count(*), ${(f.teto ?? TETO) - 1}) from
        (select 1 from public.conversations c where ${b} and c.status = 'closed' limit ${f.teto ?? TETO}) s) as closed,
      (select count(*) >= ${f.teto ?? TETO} from
        (select 1 from public.conversations c where ${b} and c.status = 'closed' limit ${f.teto ?? TETO}) s) as closed_truncada,
      (select least(count(*), ${(f.teto ?? TETO) - 1}) from
        (select 1 from public.conversations c where ${b} and c.status = 'archived' limit ${f.teto ?? TETO}) s) as archived,
      (select count(*) >= ${f.teto ?? TETO} from
        (select 1 from public.conversations c where ${b} and c.status = 'archived' limit ${f.teto ?? TETO}) s) as archived_truncada,
      (select count(*) from public.conversations c
        where ${whereVelho(f, { excluirPessoal: false })}
          and public.contato_pessoal(c)
          and public.contato_dono_pessoal(c) = '${usuario}') as pessoal
  `;
}

/** A mesma pergunta, agora numa chamada só. */
function contagensNovas(f: Filtros): string {
  const n = (v: string | undefined) => (v ? `'${v}'` : "null");
  return `select public.fn_inbox_contagens(
    '${f.org ?? ORG}', ${n(f.canal)}, ${n(f.setor)}, ${n(f.atendente)},
    ${f.naoLidas ? "true" : "false"}, '${f.usuario ?? AGENTE}',
    ${lista(f.participadas, "uuid")}, ${lista(f.comandos, "text")},
    ${f.prefiltro === false ? "false" : "true"},
    '${ENCERRADOS}'::text[], '${TERMINAIS}'::text[],
    ${lista(f.desativados, "uuid")},
    '{${SETOR_1},${SETOR_2}}'::uuid[], ${f.teto ?? TETO})::text as placar`;
}

const COMANDOS_SEM_AUTOMATICO = ["aguardando", "ninguem"];
const COMANDOS_COM_AUTOMATICO = ["aguardando", "ninguem", "automatico"];

const COMBINACOES: Filtros[] = [
  {
    nome: "sem filtro nenhum (gerente, org inteira)",
    usuario: GERENTE,
    comandos: COMANDOS_COM_AUTOMATICO,
    pessoais: [PESSOAL_DO_AGENTE, PESSOAL_DO_COLEGA],
    visiveis: [],
  },
  {
    nome: "agente no próprio escopo, com os pessoais dele",
    usuario: AGENTE,
    comandos: COMANDOS_SEM_AUTOMATICO,
    pessoais: [PESSOAL_DO_AGENTE, PESSOAL_DO_COLEGA],
    visiveis: [PESSOAL_DO_AGENTE],
    participadas: [CONV_PARTICIPADA],
  },
  {
    nome: "só não lidas",
    usuario: AGENTE,
    comandos: COMANDOS_SEM_AUTOMATICO,
    naoLidas: true,
  },
  {
    nome: "recorte de uma fila",
    usuario: AGENTE,
    comandos: COMANDOS_SEM_AUTOMATICO,
    setor: SETOR_1,
  },
  {
    nome: "canal desativado fora",
    usuario: AGENTE,
    comandos: COMANDOS_SEM_AUTOMATICO,
    desativados: [SESSAO_DESATIVADA],
  },
  {
    nome: "um canal e um atendente escolhidos",
    usuario: GERENTE,
    comandos: COMANDOS_COM_AUTOMATICO,
    canal: SESSAO,
    atendente: AGENTE,
  },
  {
    nome: "atendente escolhido e pessoal visivel (tri-5856)",
    usuario: AGENTE,
    comandos: COMANDOS_SEM_AUTOMATICO,
    atendente: COLEGA,
    pessoais: [PESSOAL_DO_AGENTE, PESSOAL_DO_COLEGA],
    visiveis: [PESSOAL_DO_AGENTE],
  },
];

/** O mapa por fila como a rota o montava: uma contagem por setor, sem o setor da URL. */
function mapaVelho(f: Filtros): string {
  const semSetor = whereVelho(f, { comSetor: false });
  return `
    select jsonb_object_agg(id, n)
      from (
        select s.id,
               (select count(*) from public.conversations c
                 where ${semSetor} and c.sector_id = s.id and ${preVelho(f)}
                   and public.comando_da_conversa(c) = any(${lista(f.comandos, "text")})) as n
          from (values ('${SETOR_1}'::uuid), ('${SETOR_2}'::uuid)) as s(id)
      ) t`;
}

function comparar(f: Filtros): { velho: Record<string, unknown>; novo: Record<string, unknown> } {
  const linha = como(
    f.usuario,
    `with v as (${contagensVelhas(f)}), novo as (${contagensNovas(f)})
     select row_to_json(v)::text || '|' || (select placar from novo) from v;`,
  );
  // `noUncheckedIndexedAccess` não estreita índice por `split` — o default cobre
  // o caso (impossível) de a linha não ter o separador.
  const [velho = "", novo = ""] = linha.split("|");
  return { velho: JSON.parse(velho) as Record<string, unknown>, novo: JSON.parse(novo) as Record<string, unknown> };
}

beforeAll(() => {
  semear();
});

describe("a passada única devolve os MESMOS números (#4325, causa 1)", () => {
  it("a função existe, é INVOKER e não abre para `anon`", () => {
    const assinatura =
      "public.fn_inbox_contagens(uuid,uuid,uuid,uuid,boolean,uuid,uuid[],text[],boolean,text[],text[],uuid[],uuid[],integer)";
    const linha = sql(`
      select prosecdef::text || '|' ||
             has_function_privilege('authenticated', '${assinatura}', 'execute')::text || '|' ||
             has_function_privilege('anon', '${assinatura}', 'execute')::text
        from pg_proc where oid = '${assinatura}'::regprocedure;
    `);
    // `prosecdef = false` é o que mantém a RLS de `conversations` valendo: um
    // `definer` devolveria a contagem da organização inteira para um agent em
    // modo own*.
    expect(linha).toBe("false|true|false");
  });

  it.each(COMBINACOES.map((f) => [f.nome, f] as const))(
    "seis números iguais: %s",
    (_nome, filtros) => {
      const { velho, novo } = comparar(filtros);
      for (const aba of ["fila", "automatico", "mine", "all", "closed", "archived", "pessoal"]) {
        expect(novo[aba], `${aba} divergiu (${_nome})`).toBe(velho[aba]);
      }
      expect(novo.closed_truncada, `closed_truncada divergiu (${_nome})`).toBe(velho.closed_truncada);
      expect(novo.archived_truncada, `archived_truncada divergiu (${_nome})`).toBe(velho.archived_truncada);
    },
  );

  it.each(COMBINACOES.map((f) => [f.nome, f] as const))(
    "mapa por fila igual, e sem zerar pelo setor da URL: %s",
    (_nome, filtros) => {
      const velho = JSON.parse(
        como(filtros.usuario, `select (${mapaVelho(filtros)})::text;`),
      ) as Record<string, number>;
      const novo = comparar(filtros).novo.por_fila as Record<string, number>;
      expect(novo).toEqual(velho);
      // A fila que não é a da URL continua contando: era o defeito de manter o
      // `sector_id` na hora de recortar por setor (`sector_id = A AND = B`).
      if (filtros.setor) {
        expect(Object.values(novo).filter((n) => n > 0).length).toBeGreaterThan(0);
      }
    },
  );
});

describe("as bordas que o badge já prometia (#4451, #4434)", () => {
  it("no teto: 99 e a aba em `truncadas`", () => {
    const { novo } = comparar({
      nome: "teto",
      usuario: GERENTE,
      comandos: COMANDOS_COM_AUTOMATICO,
    });
    expect(novo.closed).toBe(99);
    expect(novo.closed_truncada).toBe(true);
  });

  it("pasta vazia diz ZERO — nunca 1, o defeito do `planned`", () => {
    const { novo } = comparar({
      nome: "vazia",
      usuario: GERENTE,
      comandos: COMANDOS_COM_AUTOMATICO,
      canal: SESSAO_B, // não é canal desta organização
    });
    expect(novo.closed).toBe(0);
    expect(novo.closed_truncada).toBe(false);
    expect(novo.archived).toBe(0);
  });

  it("pessoal de outra pessoa não entra na conta de ninguém", () => {
    const doAgente = comparar({
      nome: "pessoal do agente",
      usuario: AGENTE,
      comandos: COMANDOS_SEM_AUTOMATICO,
      pessoais: [PESSOAL_DO_AGENTE, PESSOAL_DO_COLEGA],
      visiveis: [PESSOAL_DO_AGENTE],
    }).novo;
    const doColega = comparar({
      nome: "pessoal do colega",
      usuario: COLEGA,
      comandos: COMANDOS_SEM_AUTOMATICO,
      pessoais: [PESSOAL_DO_AGENTE, PESSOAL_DO_COLEGA],
      visiveis: [PESSOAL_DO_COLEGA],
    }).novo;
    // Cada um vê o SEU: a lista de visíveis é o que separa, e ela vem do TS.
    expect(doAgente.pessoal).toBe(1);
    expect(doColega.pessoal).toBe(1);
    // Contrato 9765: sem lista de ids no TS, o RPC deriva o dono do banco a
    // partir de p_usuario. AGENTE é dono de um pessoal, então a contagem é 1
    // (e o pessoal do colega continua fora de `all`).
    const semLista = comparar({
      nome: "sem lista de ids",
      usuario: AGENTE,
      comandos: COMANDOS_SEM_AUTOMATICO,
    }).novo;
    expect(semLista.pessoal).toBe(1);
    expect(semLista.all).toBe(doAgente.all);
  });
});

describe("a RLS continua valendo na função (security invoker)", () => {
  it("a organização A não devolve nada da B — e a B não devolve nada da A", () => {
    const daA = comparar({ nome: "A", usuario: GERENTE, comandos: COMANDOS_COM_AUTOMATICO });
    expect(daA.novo.all).toBeGreaterThan(0);

    // O org id da A pedido por quem só pertence à B: a policy corta tudo.
    const cruzado = JSON.parse(
      como(AGENTE, `${contagensNovas({ nome: "cruzado", usuario: AGENTE, org: ORG_B, comandos: COMANDOS_COM_AUTOMATICO })}`),
    ) as Record<string, number>;
    for (const aba of ["fila", "automatico", "mine", "all", "closed", "archived", "pessoal"]) {
      expect(cruzado[aba], `${aba} vazou entre organizações`).toBe(0);
    }
  });

  it("o agente em modo own* conta MENOS que o gerente da mesma organização", () => {
    const doGerente = comparar({ nome: "gerente", usuario: GERENTE, comandos: COMANDOS_COM_AUTOMATICO });
    const doAgente = comparar({ nome: "agente", usuario: AGENTE, comandos: COMANDOS_COM_AUTOMATICO });
    expect(doAgente.novo.all as number).toBeLessThan(doGerente.novo.all as number);
    // O que é dele, ele conta: uma conversa atribuída + a pasta em que ele é dono.
    expect(doAgente.novo.mine as number).toBeGreaterThanOrEqual(1);
  });
});

/**
 * O Automático com atendente escolhido (9765). A reescrita da 9765 chegou a
 * perder o `b.do_atendente` de `n_automatico`, e nenhum caso acima reprovava:
 * o cenário principal não tem agente de IA no ar, então nenhuma conversa é
 * `automatico` e o número é zero dos dois lados. Aqui há um agente publicado
 * no número, e a conversa sem dono É `automatico` (controle positivo); com um
 * atendente escolhido no filtro, a aba conta só o que é dele — e o automático
 * não tem dono, então conta zero, como a régua antiga.
 */
describe("Automático respeita o atendente escolhido (9765)", () => {
  const ORG_C = "eeee0000-0000-4000-8000-000000000003";
  const GERENTE_C = "eeee0000-1111-4000-8000-000000000005";
  const ATENDENTE_C = "eeee0000-1111-4000-8000-000000000006";
  const SESSAO_C = "eeee0000-2222-4000-8000-000000000004";
  const AGENTE_IA_C = "eeee0000-9999-4000-8000-000000000001";
  const VERSAO_C = "eeee0000-9999-4000-8000-000000000002";

  beforeAll(() => {
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name, settings)
        values ('${ORG_C}', 'inv-inbox-3', 'Inv Inbox 3', 'Inv Inbox 3',
                '{"visibility_mode":"own_and_unassigned"}'::jsonb)
        on conflict do nothing;
      insert into auth.users (id, email) values
        ('${GERENTE_C}', 'inbox-gerente-c@invariant.test'),
        ('${ATENDENTE_C}', 'inbox-atendente-c@invariant.test')
        on conflict do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
        ('${GERENTE_C}', '${ORG_C}', 'manager', now()),
        ('${ATENDENTE_C}', '${ORG_C}', 'agent', now())
        on conflict do nothing;
      do $inv$ begin
        insert into public.channel_sessions
          (id, organization_id, provider, waha_session_name, webhook_secret_encrypted, status, display_name, metadata)
          values ('${SESSAO_C}', '${ORG_C}', 'waha', 'inv-inbox-c', '\\x00'::bytea, 'WORKING', 'Inv C',
                  '{"ai_gate":"open"}'::jsonb);
      exception when unique_violation then null; end $inv$;
      insert into public.contacts (id, organization_id, display_name, phone_number) values
        ('eeee0000-4444-4000-8000-00000000000b', '${ORG_C}', 'Inv C IA', '+5511911119001'),
        ('eeee0000-4444-4000-8000-00000000000c', '${ORG_C}', 'Inv C dono', '+5511911119002')
        on conflict do nothing;
      insert into public.ai_agents (id, organization_id, name, system_prompt)
        values ('${AGENTE_IA_C}', '${ORG_C}', 'Inv agente C', 'x')
        on conflict (id) do nothing;
      insert into public.ai_agent_versions
        (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status)
        values ('${VERSAO_C}', '${ORG_C}', '${AGENTE_IA_C}', 1, 'x', 'anthropic', 'm', '${SESSAO_C}', 'published')
        on conflict (id) do nothing;
      update public.ai_agents set published_version_id = '${VERSAO_C}' where id = '${AGENTE_IA_C}';
      insert into public.conversations
        (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id)
        values
          ('eeee0000-6666-4000-8000-00000000000d', '${ORG_C}', 'eeee0000-4444-4000-8000-00000000000b',
           '${SESSAO_C}', 'open', null),
          ('eeee0000-6666-4000-8000-00000000000e', '${ORG_C}', 'eeee0000-4444-4000-8000-00000000000c',
           '${SESSAO_C}', 'open', '${ATENDENTE_C}')
        on conflict do nothing;
    `);
  });

  it("sem atendente escolhido, a conversa sem dono conta no Automático (controle)", () => {
    const { velho, novo } = comparar({
      nome: "automatico sem atendente",
      usuario: GERENTE_C,
      org: ORG_C,
      canal: SESSAO_C,
      comandos: COMANDOS_COM_AUTOMATICO,
    });
    expect(velho.automatico).toBe(1);
    expect(novo.automatico).toBe(1);
  });

  it("com atendente escolhido, o Automático conta só o dele: zero", () => {
    const { velho, novo } = comparar({
      nome: "automatico com atendente",
      usuario: GERENTE_C,
      org: ORG_C,
      canal: SESSAO_C,
      atendente: ATENDENTE_C,
      comandos: COMANDOS_COM_AUTOMATICO,
    });
    expect(velho.automatico).toBe(0);
    expect(novo.automatico, "n_automatico ignorou o atendente escolhido").toBe(0);
  });
});

/**
 * A função não paga compilação JIT (9803). O corpo dela chama os campos
 * calculados por linha, e o custo estimado cresce com o número de conversas:
 * passa dos limiares do JIT com algumas centenas delas, e cada chamada gastava
 * mais tempo compilando do que contando (3 mil conversas: ~1.200 ms com JIT,
 * ~70 ms sem). O Inbox chama esta função a cada 30 s, por pessoa logada.
 */
describe("a função das contagens não compila com JIT (9803)", () => {
  const ASSINATURA =
    "public.fn_inbox_contagens(uuid,uuid,uuid,uuid,boolean,uuid,uuid[],text[],boolean,text[],text[],uuid[],uuid[],integer)";

  /**
   * Os planos de DENTRO da função, pelo auto_explain. `jit_above_cost = 0` faz o
   * papel do volume: qualquer consulta que aceite JIT compila.
   */
  function planosDaFuncao(antes = ""): string {
    const roteiro = `
      begin;
      ${antes}
      load 'auto_explain';
      set auto_explain.log_min_duration = 0;
      set auto_explain.log_nested_statements = on;
      set auto_explain.log_analyze = on;
      set auto_explain.log_timing = off;
      set client_min_messages = log;
      set jit = on;
      set jit_above_cost = 0;
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${GERENTE}"}', false);
      ${contagensNovas({ nome: "jit", usuario: GERENTE, comandos: COMANDOS_COM_AUTOMATICO })};
      rollback;
    `;
    const r = spawnSync(
      "docker",
      ["exec", "-i", process.env.TEST_DB_CONTAINER ?? "", "psql", "-U", "postgres", "-d", "postgres",
        "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
      { input: roteiro, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    expect(r.status, r.stderr.slice(-2000)).toBe(0);
    return r.stderr;
  }

  /** O plano do corpo da função: o que varre `conversations` na CTE `base`. */
  function planoDoCorpo(planos: string): string {
    const corpo = planos.split(/(?=^.*LOG: {2}duration:)/m).filter((p) => p.includes("CTE base"));
    expect(corpo, "o auto_explain não mostrou o corpo da função").toHaveLength(1);
    return corpo[0] ?? "";
  }

  it("o corpo roda sem JIT mesmo com o custo acima do limiar", () => {
    expect(planoDoCorpo(planosDaFuncao())).not.toMatch(/^\s*JIT:/m);
  });

  it("controle: sem o `jit = off` da função, o mesmo corpo compila", () => {
    const planos = planosDaFuncao(`alter function ${ASSINATURA} reset jit;`);
    expect(planoDoCorpo(planos)).toMatch(/^\s*JIT:/m);
  });
});
