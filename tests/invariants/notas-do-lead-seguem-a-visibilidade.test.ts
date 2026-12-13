import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * AS NOTAS DO LEAD SEGUEM A VISIBILIDADE DE SEMPRE (fork, 12/12, PR #21).
 *
 * A rota `GET /conversations/[id]/notas-do-lead` (`lib/conversas/carregar-notas-do-lead.ts`)
 * lê as notas de TODAS as conversas do contato, com o cliente da sessão. Ela não
 * tem regra própria de acesso: quem decide é a RLS de `conversations` e de
 * `conversation_notes` (`fn_can_view_conversation`). Este arquivo prova, no
 * BANCO e como `authenticated`, que a consulta da família da conversa (a MESMA
 * forma da do carregador: conversas não-grupo do contato, filtradas pela org,
 * e as notas delas) não devolve nada que a pessoa já não pudesse ler:
 *
 *   a. agente do setor A, conversa irmã do setor B ........... "outro setor"
 *   b. contato com conversa (legada) noutra organização ...... "outra organização"
 *   c. own_and_unassigned, irmã atribuída a outra pessoa ..... "de outra pessoa"
 *   d. contato PESSOAL de colega .............................. "contato pessoal"
 *   e. conversa de GRUPO do contato não entra na família ..... "grupo"
 *
 * Com controle positivo em cada caso (gestor vê; a própria conversa volta).
 */

const ORG_X = "21212121-aaaa-4000-8000-000000000001"; // own_and_sector
const ORG_Y = "21212121-bbbb-4000-8000-000000000001"; // outra organização
const ORG_U = "21212121-cccc-4000-8000-000000000001"; // own_and_unassigned (padrão)

const ANA = "21212121-1111-4000-8000-000000000001"; // agent X, Atacado
const CAIO = "21212121-1111-4000-8000-000000000002"; // agent X, Financeiro
const GERENTE = "21212121-1111-4000-8000-000000000003"; // manager X
const NATALIA = "21212121-1111-4000-8000-000000000004"; // agent X, Atacado
const AGENTE_Y = "21212121-1111-4000-8000-000000000005"; // agent Y
const ZE = "21212121-1111-4000-8000-000000000006"; // agent U
const OUTRO = "21212121-1111-4000-8000-000000000007"; // agent U

const ATACADO = "21212121-5ec0-4000-8000-000000000001";
const FINANCEIRO = "21212121-5ec0-4000-8000-000000000002";

const SX1 = "21212121-c2a0-4000-8000-000000000001";
const SX2 = "21212121-c2a0-4000-8000-000000000002";
const SX3 = "21212121-c2a0-4000-8000-000000000003";
const SY1 = "21212121-c2b0-4000-8000-000000000001";
const SU1 = "21212121-c2c0-4000-8000-000000000001";
const SU2 = "21212121-c2c0-4000-8000-000000000002";
const SU3 = "21212121-c2c0-4000-8000-000000000003";

const CONTATO = "21212121-c001-4000-8000-000000000001"; // org X, duas conversas em setores diferentes
const PESSOAL = "21212121-c001-4000-8000-000000000002"; // org X, is_personal
const CONTATO_U = "21212121-c001-4000-8000-000000000003"; // org U, três conversas

const CONV_ATACADO = "21212121-c0a0-4000-8000-000000000001"; // X, Atacado, com a Ana
const CONV_FINANCEIRO = "21212121-c0a0-4000-8000-000000000002"; // X, Financeiro, com o Caio
const CONV_GRUPO = "21212121-c0a0-4000-8000-000000000003"; // X, grupo do mesmo contato, Atacado
const CONV_PESSOAL = "21212121-c0a0-4000-8000-000000000004"; // X, contato pessoal, com a Natália
const CONV_Y = "21212121-c0b0-4000-8000-000000000001"; // Y, aponta para o contato de X (dado legado)
const CONV_U_ZE = "21212121-c0c0-4000-8000-000000000001";
const CONV_U_OUTRO = "21212121-c0c0-4000-8000-000000000002";
const CONV_U_LIVRE = "21212121-c0c0-4000-8000-000000000003";

const N_ATACADO = "21212121-9e70-4000-8000-000000000001";
const N_FINANCEIRO = "21212121-9e70-4000-8000-000000000002";
const N_GRUPO = "21212121-9e70-4000-8000-000000000003";
const N_PESSOAL = "21212121-9e70-4000-8000-000000000004";
const N_Y = "21212121-9e70-4000-8000-000000000005";
const N_U_ZE = "21212121-9e70-4000-8000-000000000006";
const N_U_OUTRO = "21212121-9e70-4000-8000-000000000007";
const N_U_LIVRE = "21212121-9e70-4000-8000-000000000008";

/**
 * A consulta da família, na forma do carregador: conversas NÃO-grupo dos
 * contatos, na organização ativa, e as notas delas (também filtradas pela org).
 * `org = null` tira o filtro de organização para provar que a RLS segura sozinha.
 */
function notasDaFamilia(usuario: string, org: string | null, contatos: string[]): string[] {
  const filtroOrg = (alias: string) => (org ? `and ${alias}.organization_id = '${org}'` : "");
  const saida = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${usuario}"}', false);
    select coalesce(string_agg(n.id::text, ',' order by n.id), 'vazio')
      from public.conversation_notes n
     where n.conversation_id in (
             select c.id from public.conversations c
              where c.contact_id in (${contatos.map((c) => `'${c}'`).join(",")})
                and c.is_group = false
                ${filtroOrg("c")}
           )
       ${filtroOrg("n")};
  `);
  const linha = lastLine(saida);
  return linha === "vazio" ? [] : linha.split(",");
}

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${ANA}', 'ana@notas-do-lead.test'),
      ('${CAIO}', 'caio@notas-do-lead.test'),
      ('${GERENTE}', 'gerente@notas-do-lead.test'),
      ('${NATALIA}', 'natalia@notas-do-lead.test'),
      ('${AGENTE_Y}', 'agente-y@notas-do-lead.test'),
      ('${ZE}', 'ze@notas-do-lead.test'),
      ('${OUTRO}', 'outro@notas-do-lead.test')
    on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name, settings) values
      ('${ORG_X}', 'notas-lead-x', 'Notas X', 'Notas X', '{"visibility_mode":"own_and_sector"}'::jsonb),
      ('${ORG_Y}', 'notas-lead-y', 'Notas Y', 'Notas Y', '{}'::jsonb),
      ('${ORG_U}', 'notas-lead-u', 'Notas U', 'Notas U', '{"visibility_mode":"own_and_unassigned"}'::jsonb)
    on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ANA}', '${ORG_X}', 'agent', now()),
      ('${CAIO}', '${ORG_X}', 'agent', now()),
      ('${GERENTE}', '${ORG_X}', 'manager', now()),
      ('${NATALIA}', '${ORG_X}', 'agent', now()),
      ('${AGENTE_Y}', '${ORG_Y}', 'agent', now()),
      ('${ZE}', '${ORG_U}', 'agent', now()),
      ('${OUTRO}', '${ORG_U}', 'agent', now())
    on conflict do nothing;

    do $canal$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values
        ('${SX1}', '${ORG_X}', 'notas-lead-x1', '\\x00'::bytea),
        ('${SX2}', '${ORG_X}', 'notas-lead-x2', '\\x00'::bytea),
        ('${SX3}', '${ORG_X}', 'notas-lead-x3', '\\x00'::bytea),
        ('${SY1}', '${ORG_Y}', 'notas-lead-y1', '\\x00'::bytea),
        ('${SU1}', '${ORG_U}', 'notas-lead-u1', '\\x00'::bytea),
        ('${SU2}', '${ORG_U}', 'notas-lead-u2', '\\x00'::bytea),
        ('${SU3}', '${ORG_U}', 'notas-lead-u3', '\\x00'::bytea);
    exception when unique_violation then null; end $canal$;

    insert into public.contacts (id, organization_id, display_name, is_personal) values
      ('${CONTATO}', '${ORG_X}', 'Contato com dois numeros', false),
      ('${PESSOAL}', '${ORG_X}', 'Contato pessoal da colega', true),
      ('${CONTATO_U}', '${ORG_U}', 'Contato com tres conversas', false)
    on conflict (id) do nothing;

    insert into public.attendant_sectors (id, organization_id, name) values
      ('${ATACADO}', '${ORG_X}', 'Atacado'),
      ('${FINANCEIRO}', '${ORG_X}', 'Financeiro')
    on conflict (id) do nothing;

    insert into public.attendant_sector_members (organization_id, user_id, sector_id) values
      ('${ORG_X}', '${ANA}', '${ATACADO}'),
      ('${ORG_X}', '${NATALIA}', '${ATACADO}'),
      ('${ORG_X}', '${CAIO}', '${FINANCEIRO}')
    on conflict do nothing;

    insert into public.conversations
      (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assigned_at, sector_id, is_group, group_chat_id)
    values
      ('${CONV_ATACADO}', '${ORG_X}', '${CONTATO}', '${SX1}', 'claimed', '${ANA}', now(), '${ATACADO}', false, null),
      ('${CONV_FINANCEIRO}', '${ORG_X}', '${CONTATO}', '${SX2}', 'claimed', '${CAIO}', now(), '${FINANCEIRO}', false, null),
      ('${CONV_GRUPO}', '${ORG_X}', '${CONTATO}', '${SX3}', 'open', null, null, '${ATACADO}', true, 'notas-lead@g.us'),
      ('${CONV_PESSOAL}', '${ORG_X}', '${PESSOAL}', '${SX1}', 'claimed', '${NATALIA}', now(), '${ATACADO}', false, null),
      ('${CONV_Y}', '${ORG_Y}', '${CONTATO}', '${SY1}', 'claimed', '${AGENTE_Y}', now(), null, false, null),
      ('${CONV_U_ZE}', '${ORG_U}', '${CONTATO_U}', '${SU1}', 'claimed', '${ZE}', now(), null, false, null),
      ('${CONV_U_OUTRO}', '${ORG_U}', '${CONTATO_U}', '${SU2}', 'claimed', '${OUTRO}', now(), null, false, null),
      ('${CONV_U_LIVRE}', '${ORG_U}', '${CONTATO_U}', '${SU3}', 'open', null, null, null, false, null)
    on conflict (id) do nothing;

    insert into public.conversation_notes (id, organization_id, conversation_id, body, created_by_name) values
      ('${N_ATACADO}', '${ORG_X}', '${CONV_ATACADO}', 'nota do atacado', 'seed'),
      ('${N_FINANCEIRO}', '${ORG_X}', '${CONV_FINANCEIRO}', 'nota do financeiro', 'seed'),
      ('${N_GRUPO}', '${ORG_X}', '${CONV_GRUPO}', 'nota do grupo', 'seed'),
      ('${N_PESSOAL}', '${ORG_X}', '${CONV_PESSOAL}', 'nota do contato pessoal', 'seed'),
      ('${N_Y}', '${ORG_Y}', '${CONV_Y}', 'nota da outra organizacao', 'seed'),
      ('${N_U_ZE}', '${ORG_U}', '${CONV_U_ZE}', 'nota do ze', 'seed'),
      ('${N_U_OUTRO}', '${ORG_U}', '${CONV_U_OUTRO}', 'nota de outra pessoa', 'seed'),
      ('${N_U_LIVRE}', '${ORG_U}', '${CONV_U_LIVRE}', 'nota da conversa livre', 'seed')
    on conflict (id) do nothing;
  `);
});

describe("notas do lead — a família da conversa não amplia a visibilidade", () => {
  it("(a) outro setor: a Ana (Atacado) lê a nota da conversa dela e NÃO a da irmã do Financeiro", () => {
    const ana = notasDaFamilia(ANA, ORG_X, [CONTATO]);
    expect(ana).toContain(N_ATACADO);
    expect(ana).not.toContain(N_FINANCEIRO);
    // O outro lado do par, e o controle positivo do gestor (org-wide).
    expect(notasDaFamilia(CAIO, ORG_X, [CONTATO])).toEqual([N_FINANCEIRO]);
    expect(notasDaFamilia(GERENTE, ORG_X, [CONTATO]).sort()).toEqual([N_ATACADO, N_FINANCEIRO].sort());
  });

  it("(b) outra organização: nada da org Y volta, nem sem o filtro de organização", () => {
    expect(notasDaFamilia(ANA, ORG_X, [CONTATO])).not.toContain(N_Y);
    expect(notasDaFamilia(GERENTE, ORG_X, [CONTATO])).not.toContain(N_Y);
    // Sem o filtro do carregador, a RLS segura sozinha.
    expect(notasDaFamilia(GERENTE, null, [CONTATO])).not.toContain(N_Y);
    // E o agente da org Y não vê nada da org X pelo mesmo contato.
    const y = notasDaFamilia(AGENTE_Y, null, [CONTATO]);
    expect(y).not.toContain(N_ATACADO);
    expect(y).not.toContain(N_FINANCEIRO);
  });

  it("(c) own_and_unassigned: a irmã atribuída a OUTRA pessoa não volta; a livre e a própria voltam", () => {
    expect(notasDaFamilia(ZE, ORG_U, [CONTATO_U]).sort()).toEqual([N_U_ZE, N_U_LIVRE].sort());
    expect(notasDaFamilia(OUTRO, ORG_U, [CONTATO_U]).sort()).toEqual([N_U_OUTRO, N_U_LIVRE].sort());
  });

  it("(d) contato pessoal de colega: a nota não volta para a Ana; a dona lê", () => {
    expect(notasDaFamilia(ANA, ORG_X, [PESSOAL])).toEqual([]);
    expect(notasDaFamilia(NATALIA, ORG_X, [PESSOAL])).toEqual([N_PESSOAL]);
  });

  it("(e) grupo: a conversa de grupo do contato não entra na família", () => {
    expect(notasDaFamilia(GERENTE, ORG_X, [CONTATO])).not.toContain(N_GRUPO);
    // Controle: a nota do grupo existe e é legível pela consulta direta do gestor.
    const direto = lastLine(
      sql(`
        set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${GERENTE}"}', false);
        select count(*) from public.conversation_notes where id = '${N_GRUPO}';
      `),
    );
    expect(direto).toBe("1");
  });
});
