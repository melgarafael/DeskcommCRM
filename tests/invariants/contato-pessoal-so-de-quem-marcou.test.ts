/**
 * 9795 — conversa e ficha pessoais são lidas só por quem as marcou: a régua de
 * `podeVerPessoal` (lib/inbox/pessoal.ts) no banco, lida como `authenticated`.
 *
 * Quatro conversas pessoais da DONA (uma atribuída à atendente, uma sem responsável, uma
 * com a atendente como participante e uma no setor dela), e o par comum de cada uma: o par
 * é o controle — quem não alcança a pessoal alcança a comum no mesmo estado.
 */
import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import { countAs, lastLine, sql, writeCountAs } from "./gov-helpers";

const id = (n: number) => `97950000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const DONA = id(11);
const ADMIN = id(12);
const GERENTE = id(13);
const LEITOR = id(14);
const ATENDENTE = id(15);
const PLATAFORMA = id(16);
const COLEGA = id(17);
const SESSAO = id(21);
const SETOR = id(22);
const FUNIL = id(23);
const ETAPA = id(24);
const FLUXO = id(25);
const VERSAO = id(26);
const CPF = "52998224725";

const ESTADOS = ["atribuída", "sem responsável", "com participante", "no setor"] as const;
/** Contato, conversa e o resto da família de cada caso: a pessoal em `i`, a comum em `i + 10`. */
const contato = (i: number) => id(100 + i);
const conversa = (i: number) => id(200 + i);
const negocio = (i: number) => id(300 + i);
const caso = (i: number) => id(400 + i);
const PESSOAL = 0;
const COMUM = 10;
const SEM_DONO = 30;

const PAPEIS = { DONA, ADMIN, GERENTE, LEITOR, ATENDENTE, PLATAFORMA };
/** Quantas linhas cada papel lê, na ordem de `PAPEIS`. */
const leem = (tabela: string, onde: string) =>
  Object.values(PAPEIS).map((quem) => countAs(quem, `select count(*) from public.${tabela} where ${onde};`));
const SO_A_DONA = [1, 0, 0, 0, 0, 0];
const TODOS = [1, 1, 1, 1, 1, 1];
const NINGUEM = [0, 0, 0, 0, 0, 0];

const como = (quem: string, consulta: string) =>
  lastLine(sql(`set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${quem}"}', false);
    ${consulta}`));

beforeAll(() => {
  const casos = [...ESTADOS.keys()].flatMap((i) => [PESSOAL + i, COMUM + i]).concat(SEM_DONO);
  sql(`
    insert into private.app_secrets (name, value) values ('cpf_key', repeat('k', 44))
      on conflict (name) do update set value = excluded.value;
    insert into auth.users (id, email) select u, u || '@invariant.test'
      from unnest(array['${[...Object.values(PAPEIS), COLEGA].join("','")}']::uuid[]) u;
    insert into public.organizations (id, slug, legal_name, display_name, settings)
      values ('${ORG}', 'pessoal-9795', 'Pessoal 9795', 'Pessoal 9795', '{"visibility_mode":"own_and_sector"}');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${DONA}', '${ORG}', 'manager', now()), ('${ADMIN}', '${ORG}', 'admin', now()),
      ('${GERENTE}', '${ORG}', 'manager', now()), ('${LEITOR}', '${ORG}', 'viewer', now()),
      ('${ATENDENTE}', '${ORG}', 'agent', now()), ('${COLEGA}', '${ORG}', 'agent', now());
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
      values ('${PLATAFORMA}', '${PLATAFORMA}', 'full', false, 'invariante 9795');
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${SESSAO}', '${ORG}', 'pessoal-9795', '\\x00'::bytea);
    insert into public.attendant_sectors (id, organization_id, name) values ('${SETOR}', '${ORG}', 'Setor');
    insert into public.attendant_sector_members (organization_id, user_id, sector_id) values
      ('${ORG}', '${ATENDENTE}', '${SETOR}'), ('${ORG}', '${COLEGA}', '${SETOR}');
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${ORG}', 'Funil', 'funil-9795');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${ETAPA}', '${ORG}', '${FUNIL}', 'Novo', 'novo', 1000);
    insert into public.followup_flow_pointers (id, organization_id, name) values ('${FLUXO}', '${ORG}', 'Fluxo 9795');
    insert into public.followup_flow_versions (id, organization_id, graph) values ('${VERSAO}', '${ORG}', '{}'::jsonb);
    insert into public.contacts (id, organization_id, display_name, cpf_hash, cpf_encrypted)
      select v.c::uuid, '${ORG}', 'busca9795 ' || v.n, repeat(md5(v.c), 2), public.encrypt_cpf('${CPF}')
        from (values ${casos.map((n) => `('${contato(n)}', ${n})`).join(", ")}) as v(c, n);
  `);
  for (const n of casos) {
    const estado = n === SEM_DONO ? 1 : n % 10;
    const responsavel = [ATENDENTE, null, COLEGA, COLEGA][estado];
    sql(`
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assigned_at, sector_id)
        values ('${conversa(n)}', '${ORG}', '${contato(n)}', '${SESSAO}', '${responsavel ? "claimed" : "open"}',
                ${responsavel ? `'${responsavel}', now()` : "null, null"}, ${estado === 3 ? `'${SETOR}'` : "null"});
      ${estado === 2 ? `insert into public.conversation_participants (organization_id, conversation_id, user_id, invited_by)
        values ('${ORG}', '${conversa(n)}', '${ATENDENTE}', '${COLEGA}');` : ""}
      insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, body)
        values ('${ORG}', '${conversa(n)}', '${SESSAO}', '${contato(n)}', 'text', 'inbound', 'assunto9795');
      insert into public.conversation_notes (organization_id, conversation_id, body, created_by_name)
        values ('${ORG}', '${conversa(n)}', 'nota', 'seed');
      insert into public.agent_cases (id, organization_id, conversation_id, title, summary, blocker)
        values ('${caso(n)}', '${ORG}', '${conversa(n)}', 'Caso', 'resumo', 'bloqueio');
      insert into public.conversation_assignment_events (organization_id, conversation_id, to_user_id, reason)
        values ('${ORG}', '${conversa(n)}', '${ATENDENTE}', 'claim');
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, owner_user_id, owner_kind)
        values ('${negocio(n)}', '${ORG}', '${FUNIL}', '${ETAPA}', 'Negócio', '${contato(n)}', '${ATENDENTE}', 'user');
      insert into public.crm_proposals (organization_id, lead_id, contact_id, conversation_id, titulo)
        values ('${ORG}', '${negocio(n)}', '${contato(n)}', '${conversa(n)}', 'Proposta');
      insert into public.contact_phones (organization_id, contact_id, phone_number)
        values ('${ORG}', '${contato(n)}', '+55119979500${String(n).padStart(2, "0")}');
      insert into public.contact_identities (organization_id, contact_id, canal, identificador)
        values ('${ORG}', '${contato(n)}', 'instagram', '9795${n}');
      insert into public.contact_field_proposals (organization_id, contact_id, campo, valor_proposto, expires_at)
        values ('${ORG}', '${contato(n)}', 'email', 'p${n}@invariant.test', now() + interval '7 days');
      insert into public.calendar_appointments (id, organization_id, contact_id, owner_user_id, title, starts_at, ends_at)
        values ('${id(500 + n)}', '${ORG}', '${contato(n)}', '${ATENDENTE}', 'Compromisso',
                now() + interval '${n} days', now() + interval '${n} days 1 hour');
      insert into public.crm_tasks (id, organization_id, title, lead_id, assigned_to)
        values ('${id(600 + n)}', '${ORG}', 'Tarefa', '${negocio(n)}', '${ATENDENTE}');
      insert into public.followup_enrollments (id, organization_id, pointer_id, version_id, contact_id, current_node_id, status)
        values ('${id(700 + n)}', '${ORG}', '${FLUXO}', '${VERSAO}', '${contato(n)}', 'n', 'completed');
    `);
  }
  // A marca vem por último, como na rota: conversa e negócio já existiam.
  sql(`
    update public.contacts set is_personal = true, personal_owner_user_id = '${DONA}'
     where id in (${[...ESTADOS.keys()].map((i) => `'${contato(PESSOAL + i)}'`).join(",")});
    update public.contacts set is_personal = true, personal_owner_user_id = null where id = '${contato(SEM_DONO)}';
  `);
});

describe("a conversa, por papel e por estado", () => {
  it.each([...ESTADOS.entries()])("%i — %s: a pessoal é só da dona; a comum, no mesmo estado, é de todos", (i) => {
    // A sem responsável chega ao atendente no modo que mostra a fila; as outras, no do setor.
    const modo = i === 1 ? "own_and_unassigned" : "own_and_sector";
    sql(`update public.organizations set settings = '{"visibility_mode":"${modo}"}' where id = '${ORG}';`);
    expect(leem("conversations", `id = '${conversa(PESSOAL + i)}'`)).toEqual(SO_A_DONA);
    expect(leem("conversations", `id = '${conversa(COMUM + i)}'`)).toEqual(TODOS);
  });
});

describe("o que pertence à conversa e à ficha segue a mesma régua", () => {
  const PELA_CONVERSA = ["messages", "conversation_notes", "agent_cases", "conversation_assignment_events"];
  const PELO_CONTATO = ["crm_proposals", "contact_phones", "contact_identities"];

  it.each(PELA_CONVERSA)("%s", (tabela) => {
    for (const i of ESTADOS.keys()) {
      const pessoais = leem(tabela, `conversation_id = '${conversa(PESSOAL + i)}'`);
      const comuns = leem(tabela, `conversation_id = '${conversa(COMUM + i)}'`);
      expect(pessoais.slice(1), ESTADOS[i]).toEqual([0, 0, 0, 0, 0]);
      expect(pessoais[0], ESTADOS[i]).toBeGreaterThan(0);
      // Controle: a gestão, o leitor e a plataforma leem a comum (caso é só dos membros).
      const plataforma = tabela !== "agent_cases";
      expect([1, 2, 3, 5].map((p) => comuns[p]! > 0), ESTADOS[i]).toEqual([true, true, true, plataforma]);
    }
  });

  it.each(PELO_CONTATO)("%s", (tabela) => {
    for (const i of ESTADOS.keys()) {
      const onde = (n: number) => `contact_id = '${contato(n)}'`;
      expect(leem(tabela, onde(PESSOAL + i)).slice(0, 5), ESTADOS[i]).toEqual([1, 0, 0, 0, 0]);
      expect(leem(tabela, onde(COMUM + i)).slice(0, 5), ESTADOS[i]).toEqual([1, 1, 1, 1, 1]);
    }
  });

  it("contact_field_proposals: a sugestão segue a conversa do contato", () => {
    for (const i of ESTADOS.keys()) {
      const onde = (n: number) => `contact_id = '${contato(n)}'`;
      expect(leem("contact_field_proposals", onde(PESSOAL + i)).slice(0, 5), ESTADOS[i]).toEqual([1, 0, 0, 0, 0]);
      // No modo do setor, a conversa sem responsável não chega ao atendente.
      expect(leem("contact_field_proposals", onde(COMUM + i)).slice(0, 5), ESTADOS[i]).toEqual([1, 1, 1, 1, i === 1 ? 0 : 1]);
    }
  });

  it("proposta sem contato segue visível a quem enxerga o negócio", () => {
    const proposta = lastLine(sql(`with p as (insert into public.crm_proposals (organization_id, lead_id, contact_id, titulo, status)
      values ('${ORG}', '${negocio(COMUM)}', null, 'Sem contato', 'cancelada') returning id) select id from p;`));
    expect(leem("crm_proposals", `id = '${proposta}'`).slice(0, 5)).toEqual([1, 1, 1, 1, 1]);
  });

  it("contacts: a ficha é só da dona, e a comum é de todos", () => {
    for (const i of ESTADOS.keys()) {
      expect(leem("contacts", `id = '${contato(PESSOAL + i)}'`)).toEqual(SO_A_DONA);
      expect(leem("contacts", `id = '${contato(COMUM + i)}'`)).toEqual(TODOS);
    }
  });

  it("event_log: o evento da mensagem, o da conversa e o do contato", () => {
    const evento = (n: number, carga: string, entidade: string | null) =>
      lastLine(sql(`with e as (insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
        values ('${ORG}', 'invariante.pessoal', 'x', ${entidade ? `'${entidade}'` : "null"}, '${carga}'::jsonb) returning id)
        select id from e;`));
    for (const n of [PESSOAL, COMUM]) {
      const esperado = n === PESSOAL ? [1, 0, 0, 0, 0, 0] : [1, 1, 1, 1, 1, 1];
      for (const e of [
        evento(n, `{"contact_id":"${contato(n)}"}`, null),
        evento(n, `{"conversation_id":"${conversa(n)}"}`, null),
        evento(n, "{}", conversa(n)),
        evento(n, "{}", contato(n)),
      ]) expect(leem("event_log", `id = '${e}'`)).toEqual(esperado);
    }
    // Payload fora do formato não derruba a leitura.
    expect(leem("event_log", `id = '${evento(COMUM, '{"contact_id":"x","conversation_id":null}', null)}'`)).toEqual(TODOS);
  });
});

describe("os avisos da Central", () => {
  const FICHAS: Record<string, (n: number) => string> = {
    conversation: conversa, agent_case: caso, lead: negocio, contact: contato,
    jailbreak_escalation: contato, lgpd_escalation: contato,
    appointment: (n) => id(500 + n), task: (n) => id(600 + n), followup_enrollment: (n) => id(700 + n),
  };
  const quemVe = (tipo: string, ref: string, para: string | null = null) => {
    const aviso = lastLine(sql(`with a as (
      insert into public.agent_inbox_items (organization_id, kind, ref_kind, ref_id, para_user_id, title)
      values ('${ORG}', 'other', '${tipo}', '${ref}', ${para ? `'${para}'` : "null"}, gen_random_uuid()::text) returning id) select id from a;`));
    return leem("agent_inbox_items", `id = '${aviso}'`).slice(0, 5);
  };

  it.each(Object.entries(FICHAS))("%s: o de contato pessoal é só da dona, também com destinatário", (tipo, ref) => {
    expect(quemVe(tipo, ref(PESSOAL))).toEqual([1, 0, 0, 0, 0]);
    expect(quemVe(tipo, ref(PESSOAL), ATENDENTE)).toEqual([0, 0, 0, 0, 0]);
    expect(quemVe(tipo, ref(COMUM))).toEqual([1, 1, 1, 1, 1]);
    expect(quemVe(tipo, ref(COMUM), ATENDENTE)).toEqual([0, 0, 0, 0, 1]);
  });
});

describe("a escrita pela sessão", () => {
  it("só a dona edita a ficha e a conversa pessoais", () => {
    const ficha = (q: string, n: number) =>
      writeCountAs(q, `update public.contacts set city = 'X' where id = '${contato(n)}'`);
    expect([DONA, ADMIN, ATENDENTE].map((q) => ficha(q, PESSOAL))).toEqual([1, 0, 0]);
    expect([DONA, ADMIN, ATENDENTE].map((q) => ficha(q, COMUM))).toEqual([1, 1, 1]);
    const conv = (q: string, n: number) =>
      writeCountAs(q, `update public.conversations set tags = '{}' where id = '${conversa(n)}'`);
    expect([DONA, ADMIN, ATENDENTE].map((q) => conv(q, PESSOAL))).toEqual([1, 0, 0]);
    expect([DONA, ADMIN, ATENDENTE].map((q) => conv(q, COMUM))).toEqual([1, 1, 1]);
  });

  it.each(Object.entries({ agent: ATENDENTE, manager: GERENTE, viewer: LEITOR }))(
    "a marca e o dono são gravados só pelo servidor: %s",
    (papel, quem) => {
      // Recusado pelo gatilho, ou nenhuma linha ao alcance da escrita (viewer no update).
      const grava = (dml: string) => {
        try {
          return writeCountAs(quem, dml);
        } catch (e) {
          expect(String(e)).toMatch(/contacts_pessoal_so_pelo_servidor/);
          return 0;
        }
      };
      const editam = papel === "viewer" ? 0 : 1;
      const nova = (colunas: string, valores: string) =>
        grava(`insert into public.contacts (organization_id, display_name${colunas}) values ('${ORG}', 'Marca'${valores})`);
      expect(nova(", is_personal", ", true")).toBe(0);
      expect(nova(", personal_owner_user_id", `, '${quem}'`)).toBe(0);
      expect(nova(", is_personal, personal_owner_user_id", `, true, '${quem}'`)).toBe(0);
      expect(nova(", is_personal", ", false")).toBe(editam);

      const alvo = `where id = '${contato(COMUM)}'`;
      expect(grava(`update public.contacts set is_personal = true ${alvo}`)).toBe(0);
      expect(grava(`update public.contacts set personal_owner_user_id = '${quem}' ${alvo}`)).toBe(0);
      expect(grava(`update public.contacts set is_personal = is_personal, city = 'Y' ${alvo}`)).toBe(editam);
    },
  );

  it("quem marcou desmarca pela rota, não pela sessão", () => {
    expect(() => writeCountAs(DONA, `update public.contacts set is_personal = false, personal_owner_user_id = null
      where id = '${contato(PESSOAL)}'`)).toThrow(/contacts_pessoal_so_pelo_servidor/);
    // Controle: o papel do servidor grava.
    expect(lastLine(sql(`begin; set local role service_role;
      with w as (update public.contacts set is_personal = false, personal_owner_user_id = null
        where id = '${contato(PESSOAL)}' returning 1) select count(*) from w;
      rollback;`).replace(/\nROLLBACK$/, ""))).toBe("1");
  });

  it("criar contato e conversa comuns com `returning` segue funcionando", () => {
    expect(writeCountAs(ADMIN, `insert into public.contacts (id, organization_id, display_name) values ('${id(901)}', '${ORG}', 'Novo')`)).toBe(1);
    expect(writeCountAs(ADMIN, `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
      values ('${id(902)}', '${ORG}', '${id(901)}', '${SESSAO}', 'open')`)).toBe(1);
  });
});

describe("a ficha pessoal sem dono", () => {
  it("a conversa não é de ninguém; a ficha é lida por manager ou acima, que a adota ou desmarca", () => {
    expect(leem("conversations", `id = '${conversa(SEM_DONO)}'`)).toEqual(NINGUEM);
    expect(leem("messages", `conversation_id = '${conversa(SEM_DONO)}'`)).toEqual(NINGUEM);
    // A plataforma não é membro da organização: não tem papel nela.
    expect(leem("contacts", `id = '${contato(SEM_DONO)}'`)).toEqual([1, 1, 1, 0, 0, 0]);
  });

  it("adotada, é de quem adotou; desmarcada, é de todos", () => {
    sql(`update public.contacts set personal_owner_user_id = '${GERENTE}' where id = '${contato(SEM_DONO)}';`);
    expect(leem("conversations", `id = '${conversa(SEM_DONO)}'`)).toEqual([0, 0, 1, 0, 0, 0]);
    expect(leem("contacts", `id = '${contato(SEM_DONO)}'`)).toEqual([0, 0, 1, 0, 0, 0]);
    sql(`update public.contacts set is_personal = false, personal_owner_user_id = null where id = '${contato(SEM_DONO)}';`);
    expect(leem("contacts", `id = '${contato(SEM_DONO)}'`)).toEqual(TODOS);
    expect(leem("conversations", `id = '${conversa(SEM_DONO)}'`).slice(0, 4)).toEqual([1, 1, 1, 1]);
    sql(`update public.contacts set is_personal = true where id = '${contato(SEM_DONO)}';`);
  });
});

describe("as funções que leem fora da RLS", () => {
  it("busca nas mensagens", () => {
    const acha = (q: string, n: number) => {
      const mensagem = lastLine(sql(`select id from public.messages where conversation_id = '${conversa(n)}';`));
      return countAs(q, `select count(*) from public.fn_mensagens_da_busca('${ORG}', 'assunto9795') f where f.message_id = '${mensagem}';`);
    };
    for (const i of ESTADOS.keys()) {
      expect([DONA, ADMIN, LEITOR, ATENDENTE].map((q) => acha(q, PESSOAL + i)), ESTADOS[i]).toEqual([1, 0, 0, 0]);
      expect([DONA, ADMIN, LEITOR].map((q) => acha(q, COMUM + i)), ESTADOS[i]).toEqual([1, 1, 1]);
    }
  });

  it("busca de contatos: na aba Pessoal, o dono é quem está na sessão", () => {
    const acha = (q: string, dono: string) =>
      countAs(q, `select count(*) from public.fn_contatos_da_busca('${ORG}', 'busca9795', null, 100, true, ${dono});`);
    expect([DONA, ADMIN].map((q) => acha(q, `'${DONA}'`))).toEqual([4, 0]);
    expect(acha(ADMIN, "null")).toBe(0);
    // Controle: fora da aba, os comuns.
    expect(countAs(ADMIN, `select count(*) from public.fn_contatos_da_busca('${ORG}', 'busca9795');`)).toBe(4);
  });

  it("CPF: só a dona, nas duas assinaturas", () => {
    for (const args of [`'${contato(PESSOAL)}'`, `'${contato(PESSOAL)}', 'conferir'`]) {
      expect(como(DONA, `select public.decrypt_cpf(${args});`)).toBe(CPF);
      expect(() => como(ADMIN, `select public.decrypt_cpf(${args});`)).toThrow(/forbidden_contact/);
    }
    expect(como(ADMIN, `select public.decrypt_cpf('${contato(COMUM)}');`)).toBe(CPF);
  });

  it("prévia da transferência", () => {
    const previa = (q: string, n: number) =>
      countAs(q, `select count(*) from public.fn_previa_do_negocio_na_transferencia('${ORG}', '${conversa(n)}', '${COLEGA}');`);
    expect([DONA, ADMIN].map((q) => previa(q, PESSOAL))).toEqual([1, 0]);
    expect([DONA, ADMIN].map((q) => previa(q, COMUM))).toEqual([1, 1]);
  });

  it("juntar fichas: a pessoal só entra por quem a marcou, dos dois lados", () => {
    const junta = (q: string, secundaria: string, principal = contato(COMUM)) => () =>
      sql(`begin; set local role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${q}"}', true);
        select public.fn_mesclar_contatos('${ORG}', '${principal}', array['${secundaria}']::uuid[]);
        rollback;`);
    expect(junta(ADMIN, contato(PESSOAL + 1))).toThrow(/contato_secundario_indisponivel/);
    expect(junta(DONA, contato(PESSOAL + 1))).not.toThrow();
    expect(junta(ADMIN, contato(COMUM + 1))).not.toThrow();
    // A ficha que FICA é a pessoal.
    for (const quem of [ADMIN, GERENTE])
      expect(junta(quem, contato(COMUM + 1), contato(PESSOAL + 1))).toThrow(/contato_principal_indisponivel/);
    expect(junta(ADMIN, contato(COMUM + 1), contato(SEM_DONO))).toThrow(/contato_principal_indisponivel/);
    expect(junta(DONA, contato(COMUM + 1), contato(PESSOAL + 1))).not.toThrow();
  });

  it("sem pessoa na sessão (servidor), o conjunto é vazio", () => {
    expect(lastLine(sql("select count(*) from public.fn_contatos_pessoais_de_outras_pessoas();"))).toBe("0");
  });
});

describe("quem sai da equipe", () => {
  const OUTRA = id(2);
  const pessoalDe = (n: number) => id(1100 + n);
  const conversaDe = (n: number) => id(1200 + n);
  const naOutra = (n: number) => id(1300 + n);

  /** Pessoa com vínculo nas duas organizações e um contato pessoal em cada uma. */
  const pessoa = (n: number) => {
    const quem = id(1000 + n);
    sql(`
      insert into auth.users (id, email) values ('${quem}', '${quem}@invariant.test');
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${OUTRA}', 'pessoal-9795-b', 'Outra 9795', 'Outra 9795') on conflict (id) do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at)
        values ('${quem}', '${ORG}', 'manager', now()), ('${quem}', '${OUTRA}', 'manager', now());
      insert into public.contacts (id, organization_id, display_name, is_personal, personal_owner_user_id) values
        ('${pessoalDe(n)}', '${ORG}', 'Pessoal', true, '${quem}'),
        ('${naOutra(n)}', '${OUTRA}', 'Pessoal', true, '${quem}');
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
        values ('${conversaDe(n)}', '${ORG}', '${pessoalDe(n)}', '${SESSAO}', 'open');`);
    return quem;
  };
  /** `true|<dono>`: a marca e o dono; `true|` é a ficha pessoal sem dono. */
  const marca = (c: string) =>
    lastLine(sql(`select is_personal || '|' || coalesce(personal_owner_user_id::text, '') from public.contacts where id = '${c}';`));
  const doVinculo = (quem: string) => `where organization_id = '${ORG}' and user_id = '${quem}'`;
  const RETIRA = "update public.user_organizations set revoked_at = now()";
  const eventosDe = (n: number) =>
    lastLine(sql(`select count(*) from public.event_log where entity_id in ('${pessoalDe(n)}', '${conversaDe(n)}')
      or payload::text ~ '${pessoalDe(n)}|${conversaDe(n)}';`));

  it("pela sessão do administrador: fica sem dono, a ficha é da gestão e a conversa só abre desmarcada", () => {
    const quem = pessoa(1);
    const eventos = eventosDe(1);
    expect(leem("contacts", `id = '${pessoalDe(1)}'`)).toEqual(NINGUEM);
    expect(writeCountAs(ADMIN, `${RETIRA} ${doVinculo(quem)}`)).toBe(1);

    expect(marca(pessoalDe(1))).toBe("true|");
    expect(marca(naOutra(1))).toBe(`true|${quem}`);
    expect(eventosDe(1)).toBe(eventos);
    expect(leem("contacts", `id = '${pessoalDe(1)}'`)).toEqual([1, 1, 1, 0, 0, 0]);
    expect(leem("conversations", `id = '${conversaDe(1)}'`)).toEqual(NINGUEM);

    sql(`set role service_role; update public.contacts set is_personal = false where id = '${pessoalDe(1)}';`);
    expect(leem("contacts", `id = '${pessoalDe(1)}'`)).toEqual(TODOS);
    expect(leem("conversations", `id = '${conversaDe(1)}'`).slice(0, 4)).toEqual([1, 1, 1, 1]);
  });

  it("pelo servidor", () => {
    const quem = pessoa(2);
    sql(`set role service_role; ${RETIRA} ${doVinculo(quem)};`);
    expect(marca(pessoalDe(2))).toBe("true|");
    expect(marca(naOutra(2))).toBe(`true|${quem}`);
  });

  it("com o vínculo apagado", () => {
    const quem = pessoa(3);
    expect(writeCountAs(ADMIN, `delete from public.user_organizations ${doVinculo(quem)}`)).toBe(1);
    expect(marca(pessoalDe(3))).toBe("true|");
    expect(marca(naOutra(3))).toBe(`true|${quem}`);
  });

  it("trocar o papel, sem saída, não mexe na posse", () => {
    const quem = pessoa(4);
    expect(writeCountAs(ADMIN, `update public.user_organizations set role = 'agent', revoked_at = null ${doVinculo(quem)}`)).toBe(1);
    expect(marca(pessoalDe(4))).toBe(`true|${quem}`);
  });

  it("devolver o acesso não devolve a posse, nem tira a de quem adotou", () => {
    const quem = pessoa(5);
    expect(writeCountAs(ADMIN, `${RETIRA} ${doVinculo(quem)}`)).toBe(1);
    expect(writeCountAs(ADMIN, `update public.user_organizations set revoked_at = null ${doVinculo(quem)}`)).toBe(1);
    expect(marca(pessoalDe(5))).toBe("true|");
    sql(`update public.contacts set personal_owner_user_id = '${GERENTE}' where id = '${pessoalDe(5)}';`);
    expect(writeCountAs(ADMIN, `${RETIRA} ${doVinculo(quem)}`)).toBe(1);
    expect(marca(pessoalDe(5))).toBe(`true|${GERENTE}`);
  });

  it("excluir o usuário ou a organização inteira funciona", () => {
    const quem = pessoa(6);
    sql(`delete from auth.users where id = '${quem}';`);
    expect([marca(pessoalDe(6)), marca(naOutra(6))]).toEqual(["true|", "true|"]);

    const dono = pessoa(7);
    sql(`delete from public.organizations where id = '${OUTRA}';`);
    expect(lastLine(sql(`select count(*) from public.contacts where organization_id = '${OUTRA}';`))).toBe("0");
    expect(marca(pessoalDe(7))).toBe(`true|${dono}`);
  });

  it("quem está com o acesso retirado: a atualização do schema deixa sem dono, e só esses", () => {
    const [saiu, ativo] = [pessoa(8), pessoa(9)];
    sql(`${RETIRA} ${doVinculo(saiu)};
      update public.contacts set personal_owner_user_id = '${saiu}' where id = '${pessoalDe(8)}';
      insert into public.contacts (id, organization_id, display_name, is_personal, personal_owner_user_id)
        values ('${id(1400)}', '${ORG}', 'Sem vínculo', true, '${PLATAFORMA}');`);
    const comando = /^update public\.contacts c\n {3}set personal_owner_user_id = null\n[^;]*;/m;
    const [daMigration, doBaseline] = [
      "supabase/migrations/20261223120000_9795_contato_pessoal_so_de_quem_marcou.sql",
      "supabase/baseline.sql",
    ].map((arquivo) => readFileSync(arquivo, "utf8").match(comando)?.[0]);
    expect(daMigration).toBeTruthy();
    expect(doBaseline).toBe(daMigration);
    for (let vez = 0; vez < 2; vez++) {
      sql(daMigration!);
      expect(marca(pessoalDe(8))).toBe("true|");
      expect(marca(naOutra(8))).toBe(`true|${saiu}`);
      expect(marca(pessoalDe(9))).toBe(`true|${ativo}`);
      expect(marca(id(1400))).toBe(`true|${PLATAFORMA}`);
    }
  });
});

describe("custo", () => {
  it("a régua é avaliada uma vez por consulta, não por linha", () => {
    const plano = sql(`set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${ADMIN}"}', false);
      explain (analyze, costs off, timing off) select count(*) from public.conversations where organization_id = '${ORG}';`);
    expect(plano).toMatch(/NOT \(ANY \(contact_id = \(hashed SubPlan|NOT \(hashed SubPlan/);
  });
});
