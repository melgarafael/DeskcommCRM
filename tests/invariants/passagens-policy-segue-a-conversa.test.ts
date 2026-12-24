/**
 * QUEM LÊ UMA PASSAGEM É QUEM `fn_can_view_conversation` DIZ (migration 9799).
 *
 * A policy de `passagens_de_atendimento` chamava essa função e `fn_role_at_least` uma vez
 * por linha: com alguns milhares de passagens, a tela de Uso passava do limite de tempo do
 * banco. Agora o escopo é resolvido uma vez por consulta, e este arquivo prende as duas
 * pontas: a visibilidade é a MESMA, linha a linha, e o custo por linha não volta.
 *
 * A armadilha é a policy de `conversations`, que mostra a conversa também a quem participa
 * dela e a quem é do setor. O briefing da passagem não segue essas duas portas.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

const MODOS = {
  padrao: "{}",
  own_and_unassigned: '{"visibility_mode":"own_and_unassigned"}',
  all: '{"visibility_mode":"all"}',
  own: '{"visibility_mode":"own"}',
  own_and_sector: '{"visibility_mode":"own_and_sector"}',
  invalido: '{"visibility_mode":"lixo"}',
} as const;
type Modo = keyof typeof MODOS;
const NOMES_DOS_MODOS = Object.keys(MODOS) as Modo[];
const ORG = Object.fromEntries(NOMES_DOS_MODOS.map((m) => [m, randomUUID()])) as Record<Modo, string>;

const PESSOAS = {
  viewer: randomUUID(),
  agent: randomUUID(),
  manager: randomUUID(),
  admin: randomUUID(),
  colega: randomUUID(),
  "vínculo revogado": randomUUID(),
  "de fora": randomUUID(),
  "platform admin sem vínculo": randomUUID(),
  "platform admin que é agent": randomUUID(),
  "suporte com acesso total": randomUUID(),
  "suporte só leitura": randomUUID(),
  "manager numa empresa, agent noutra": randomUUID(),
};
type Pessoa = keyof typeof PESSOAS;
const NOMES_DAS_PESSOAS = Object.keys(PESSOAS) as Pessoa[];
const SESSAO_DE_SUPORTE: Partial<Record<Pessoa, string>> = {
  "suporte com acesso total": randomUUID(),
  "suporte só leitura": randomUUID(),
};
/** O suporte abre UMA organização: a mais restrita. */
const ORG_DO_SUPORTE = ORG.own;

/** Uma passagem por conversa; `rotulo` identifica a linha no resultado. */
const CONVERSAS = ["do agent", "do colega", "sem responsável", "participada", "do setor", "do setor sem responsável"];

const comoPessoa = (pessoa: Pessoa) => {
  const sessao = SESSAO_DE_SUPORTE[pessoa];
  const claims = { sub: PESSOAS[pessoa], role: "authenticated", ...(sessao ? { session_id: sessao } : {}) };
  return `select set_config('request.jwt.claims', '${JSON.stringify(claims)}', false);`;
};

/** `modo/conversa` de cada linha, ordenado. */
function linhas(consulta: string): string[] {
  const saida = sql(consulta).split("\n").filter(Boolean).at(-1) ?? "";
  return JSON.parse(saida) as string[];
}
const RETRATO = "coalesce(json_agg(p.body order by p.body), '[]')::text";
const DAS_ORGS = `p.organization_id in (${Object.values(ORG).map((o) => `'${o}'`).join(", ")})`;

const pelaPolicy = (pessoa: Pessoa) =>
  linhas(`set role authenticated; ${comoPessoa(pessoa)}
    select ${RETRATO} from public.passagens_de_atendimento p where ${DAS_ORGS};`);

/** A regra escrita na função, linha a linha, sem RLS no caminho. */
const pelaFuncao = (pessoa: Pessoa) =>
  linhas(`${comoPessoa(pessoa)}
    select ${RETRATO}
      from public.passagens_de_atendimento p
      join public.conversations c on c.organization_id = p.organization_id and c.id = p.conversation_id
     where ${DAS_ORGS}
       and p.organization_id in (select public.fn_user_org_ids())
       and public.fn_role_at_least(p.organization_id, 'agent')
       and public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id);`);

beforeAll(() => {
  const u = PESSOAS;
  sql(`
    insert into auth.users (id, email) values
      ${Object.values(u).map((id) => `('${id}', 'pol-${id}@invariant.test')`).join(", ")};
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason) values
      ${(["platform admin sem vínculo", "platform admin que é agent", "suporte com acesso total", "suporte só leitura"] as const)
        .map((p) => `('${u[p]}', '${u.admin}', 'full', false, 'fixture da 9799')`)
        .join(", ")};
  `);
  for (const modo of NOMES_DOS_MODOS) {
    const org = ORG[modo];
    const [canal, setor] = [randomUUID(), randomUUID()];
    const conversa = CONVERSAS.map((nome) => ({ nome, id: randomUUID(), contato: randomUUID() }));
    const responsavel: Record<string, string | null> = {
      "do agent": u.agent,
      "do colega": u.colega,
      "sem responsável": null,
      participada: u.colega,
      "do setor": u.colega,
      "do setor sem responsável": null,
    };
    const texto = (v: string | null) => (v ? `'${v}'` : "null");
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name, settings)
        values ('${org}', 'pol-${org}', 'Pol', 'Pol', '${MODOS[modo]}'::jsonb);
      insert into public.user_organizations (user_id, organization_id, role, accepted_at, revoked_at) values
        ('${u.viewer}', '${org}', 'viewer', now(), null),
        ('${u.agent}', '${org}', 'agent', now(), null),
        ('${u.manager}', '${org}', 'manager', now(), null),
        ('${u.admin}', '${org}', 'admin', now(), null),
        ('${u.colega}', '${org}', 'agent', now(), null),
        ('${u["platform admin que é agent"]}', '${org}', 'agent', now(), null),
        ('${u["vínculo revogado"]}', '${org}', 'agent', now(), now());
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${canal}', '${org}', 'pol-${canal}', '\\x00'::bytea);
      insert into public.attendant_sectors (id, organization_id, name) values ('${setor}', '${org}', 'Setor');
      insert into public.attendant_sector_members (organization_id, user_id, sector_id)
        values ('${org}', '${u.agent}', '${setor}');
      insert into public.contacts (id, organization_id, display_name) values
        ${conversa.map((c) => `('${c.contato}', '${org}', 'Contato')`).join(", ")};
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, assigned_to_user_id, sector_id) values
        ${conversa
          .map(
            (c) =>
              `('${c.id}', '${org}', '${c.contato}', '${canal}', ${texto(responsavel[c.nome] ?? null)}, ${texto(c.nome.startsWith("do setor") ? setor : null)})`,
          )
          .join(", ")};
      insert into public.conversation_participants (organization_id, conversation_id, user_id)
        values ('${org}', '${conversa.find((c) => c.nome === "participada")!.id}', '${u.agent}');
      insert into public.passagens_de_atendimento
        (organization_id, contact_id, conversation_id, motor, origem, motivo_codigo, body) values
        ${conversa
          .map((c) => `('${org}', '${c.contato}', '${c.id}', 'engine', 'pedido_explicito', 'requested_human', '${modo}/${c.nome}')`)
          .join(", ")};
    `);
  }
  sql(`
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${u["manager numa empresa, agent noutra"]}', '${ORG.own}', 'manager', now()),
      ('${u["manager numa empresa, agent noutra"]}', '${ORG.padrao}', 'agent', now());
    insert into auth.sessions (id, user_id, aal, not_after) values
      ${Object.entries(SESSAO_DE_SUPORTE)
        .map(([p, s]) => `('${s}', '${u[p as Pessoa]}', 'aal2', now() + interval '2 hours')`)
        .join(", ")};
    insert into public.platform_support_sessions (organization_id, actor_user_id, auth_session_id, access_mode, expires_at) values
      ('${ORG_DO_SUPORTE}', '${u["suporte com acesso total"]}', '${SESSAO_DE_SUPORTE["suporte com acesso total"]}', 'full', now() + interval '1 hour'),
      ('${ORG_DO_SUPORTE}', '${u["suporte só leitura"]}', '${SESSAO_DE_SUPORTE["suporte só leitura"]}', 'support_readonly', now() + interval '1 hour');
  `);
});

afterAll(() => {
  const usuarios = Object.values(PESSOAS).map((id) => `'${id}'`).join(", ");
  sql(`
    delete from public.organizations where id in (${Object.values(ORG).map((o) => `'${o}'`).join(", ")});
    delete from public.platform_admins where user_id in (${usuarios});
    delete from auth.sessions where user_id in (${usuarios});
    delete from auth.users where id in (${usuarios});
  `);
});

describe("a policy mostra as mesmas linhas que fn_can_view_conversation", () => {
  it.each(NOMES_DAS_PESSOAS)("%s, em todos os modos de visibilidade", (pessoa) => {
    expect(pelaPolicy(pessoa)).toEqual(pelaFuncao(pessoa));
  });

  // Sem os números escritos, uma semente vazia deixaria os casos acima verdes.
  it("quantas das 36 linhas cada pessoa vê", () => {
    const vistas = Object.fromEntries(NOMES_DAS_PESSOAS.map((p) => [p, pelaPolicy(p).length]));
    expect(vistas).toEqual({
      viewer: 0,
      // padrao e own_and_unassigned: 1 dele + 2 sem responsável; all: 6; os outros três: 1.
      agent: 3 + 3 + 6 + 1 + 1 + 1,
      manager: 36,
      admin: 36,
      // 3 dele + 2 sem responsável nos dois primeiros; all: 6; os outros três: 3.
      colega: 5 + 5 + 6 + 3 + 3 + 3,
      "vínculo revogado": 0,
      "de fora": 0,
      "platform admin sem vínculo": 0,
      "platform admin que é agent": 36,
      "suporte com acesso total": 6,
      "suporte só leitura": 0,
      // As 6 da empresa em que é manager + as 2 sem responsável da outra.
      "manager numa empresa, agent noutra": 6 + 2,
    });
  });

  it("o papel de uma empresa não vale na outra", () => {
    const vistas = pelaPolicy("manager numa empresa, agent noutra");
    expect(vistas.filter((l) => l.startsWith("own/"))).toHaveLength(6);
    expect(vistas.filter((l) => l.startsWith("padrao/"))).toEqual([
      "padrao/do setor sem responsável",
      "padrao/sem responsável",
    ]);
  });

  it("participante e colega de setor veem a conversa e NÃO veem a passagem", () => {
    const conversas = linhas(`set role authenticated; ${comoPessoa("agent")}
      select coalesce(json_agg(c.id), '[]')::text from public.conversations c
       where c.organization_id = '${ORG.own_and_sector}';`);
    // A dele, a que participa e as duas do setor.
    expect(conversas).toHaveLength(4);
    expect(pelaPolicy("agent").filter((l) => l.startsWith("own_and_sector/"))).toEqual([
      "own_and_sector/do agent",
    ]);
  });
});

describe("custo", () => {
  it("nenhuma das duas funções recebe a linha lida", () => {
    const plano = sql(`set role authenticated; ${comoPessoa("manager")}
      explain (verbose, costs off) select count(*) from public.passagens_de_atendimento;`);
    expect(plano).toContain("fn_conversation_scope");
    expect(plano).not.toContain("fn_can_view_conversation");
    expect(plano).not.toMatch(/fn_role_at_least\((passagens_de_atendimento\.)?organization_id/);
  });
});
