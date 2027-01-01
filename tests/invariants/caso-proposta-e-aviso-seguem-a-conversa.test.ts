/**
 * 9793 — caso, proposta e aviso da Central seguem a visibilidade da conversa e do
 * negócio a que pertencem. Tudo lido como `authenticated`, com os claims da pessoa.
 *
 * Organização própria em modo `own`: a conversa e o negócio são do BRUNO; a ANA é
 * atendente e não os enxerga; a GESTORA enxerga a organização.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { REFERENCIAS_DE_AVISO } from "@/lib/ai/inbox-destino";

import { countAs, lastLine, sql, writeCountAs } from "./gov-helpers";

const id = (n: number) => `97930000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const ANA = id(11);
const BRUNO = id(12);
const GESTORA = id(13);
const PLATAFORMA = id(14);
const SESSAO = id(21);
const CONTATO = id(31);
const CONTATO_DA_ANA = id(32);
const CONVERSA = id(41);
const CONVERSA_DA_ANA = id(42);
const FUNIL = id(51);
const ETAPA = id(52);
const NEGOCIO = id(61);
const NEGOCIO_DA_ANA = id(62);
const CASO = id(71);
const PROPOSTA = { doNegocio: id(81), daConversa: id(82), semVinculo: id(83), negocioDaAna: id(84) };
const CONTATO_SOLTO = id(33);
const FLUXO = id(53);
const VERSAO_DO_FLUXO = id(54);
/** Ficha apontada → a do Bruno e a da Ana. */
const FICHAS = {
  lead: [NEGOCIO, NEGOCIO_DA_ANA],
  contact: [CONTATO, CONTATO_DA_ANA],
  jailbreak_escalation: [CONTATO, CONTATO_DA_ANA],
  lgpd_escalation: [CONTATO, CONTATO_DA_ANA],
  followup_enrollment: [id(55), id(56)],
  appointment: [id(57), id(58)],
  task: [id(63), id(64)],
} as const;
/** Os tipos da empresa: de toda a organização. */
const DA_EMPRESA = [
  "organization", "plano", "ai_budget", "ai_agent", "ai_provider_credential", "ai_knowledge_source",
  "cache_hit_ratio", "followup_flow", "automation_rule_run", "job_queue", "cron_jobs", "channel_session",
  "number_health", "numero_mudo", "janela_de_envio_fechada", "agenda_reminder_sender", "catalog_feed_source",
  "hotelaria_propriedade",
];
/** De manager ou acima: a reserva leva o nome do hóspede, a anotação pendente é da gestão, que a aprova, e o pagamento a conferir só ela resolve. */
const DA_GESTAO = ["hotelaria_reserva", "org_memory_entry", "pagamento_recebimento"];
const AVISO = {
  daConversa: id(91), doCaso: id(92), daProposta: id(93), daOrg: id(94),
  daPropostaDaAna: id(99), daAna: id(95), doBruno: id(96), conversaApagada: id(97), pessoalDaConversa: id(98),
};

const ve = (quem: string, tabela: string, linha: string, coluna = "id") =>
  countAs(quem, `select count(*) from public.${tabela} where ${coluna} = '${linha}';`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${ANA}', 'ana-9793@invariant.test'), ('${BRUNO}', 'bruno-9793@invariant.test'),
      ('${GESTORA}', 'gestora-9793@invariant.test'), ('${PLATAFORMA}', 'plataforma-9793@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name, settings)
      values ('${ORG}', 'segue-9793', 'Segue 9793', 'Segue 9793', '{"visibility_mode":"own","colegas_podem_mexer_na_agenda":false}');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ANA}', '${ORG}', 'agent', now()), ('${BRUNO}', '${ORG}', 'agent', now()), ('${GESTORA}', '${ORG}', 'manager', now());
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
      values ('${PLATAFORMA}', '${PLATAFORMA}', 'full', false, 'invariante 9793');
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${SESSAO}', '${ORG}', 'segue-9793', '\\x00'::bytea);
    insert into public.contacts (id, organization_id, display_name) values
      ('${CONTATO}', '${ORG}', 'Contato do Bruno'), ('${CONTATO_DA_ANA}', '${ORG}', 'Contato da Ana'),
      ('${CONTATO_SOLTO}', '${ORG}', 'Contato sem negócio nem conversa');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assigned_at) values
      ('${CONVERSA}', '${ORG}', '${CONTATO}', '${SESSAO}', 'claimed', '${BRUNO}', now()),
      ('${CONVERSA_DA_ANA}', '${ORG}', '${CONTATO_DA_ANA}', '${SESSAO}', 'claimed', '${ANA}', now());
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${ORG}', 'Funil', 'funil-9793');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${ETAPA}', '${ORG}', '${FUNIL}', 'Novo', 'novo', 1000);
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, owner_user_id, owner_kind) values
      ('${NEGOCIO}', '${ORG}', '${FUNIL}', '${ETAPA}', 'Negócio do Bruno', '${CONTATO}', '${BRUNO}', 'user'),
      ('${NEGOCIO_DA_ANA}', '${ORG}', '${FUNIL}', '${ETAPA}', 'Negócio da Ana', '${CONTATO_DA_ANA}', '${ANA}', 'user');
    insert into public.agent_cases (id, organization_id, conversation_id, title, summary, blocker)
      values ('${CASO}', '${ORG}', '${CONVERSA}', 'Caso', 'resumo', 'bloqueio');
    insert into public.agent_case_events (organization_id, case_id, kind, actor_kind) values ('${ORG}', '${CASO}', 'opened', 'agent');
    insert into public.crm_proposals (id, organization_id, lead_id, contact_id, conversation_id, titulo) values
      ('${PROPOSTA.doNegocio}', '${ORG}', '${NEGOCIO}', '${CONTATO}', '${CONVERSA}', 'Do negócio'),
      ('${PROPOSTA.daConversa}', '${ORG}', null, '${CONTATO}', '${CONVERSA}', 'Só da conversa'),
      ('${PROPOSTA.semVinculo}', '${ORG}', null, '${CONTATO}', null, 'Sem vínculo'),
      ('${PROPOSTA.negocioDaAna}', '${ORG}', '${NEGOCIO_DA_ANA}', '${CONTATO_DA_ANA}', '${CONVERSA}', 'Negócio da Ana');
    insert into public.crm_proposal_items (proposal_id, organization_id, descricao, preco_unitario_cents, position)
      select p.id, p.organization_id, 'Item', 100, 1000 from public.crm_proposals p where p.organization_id = '${ORG}';
    alter table storage.objects enable row level security;
    grant select on storage.objects to anon, authenticated, service_role;
    insert into storage.objects (bucket_id, name) values
      ('propostas', '${ORG}/${PROPOSTA.doNegocio}.pdf'), ('ai-policy', '${ORG}/politica.pdf');
    insert into public.followup_flow_pointers (id, organization_id, name) values ('${FLUXO}', '${ORG}', 'Fluxo 9793');
    insert into public.followup_flow_versions (id, organization_id, graph)
      values ('${VERSAO_DO_FLUXO}', '${ORG}', '{}'::jsonb);
    insert into public.followup_enrollments (id, organization_id, pointer_id, version_id, contact_id, current_node_id, status) values
      ('${FICHAS.followup_enrollment[0]}', '${ORG}', '${FLUXO}', '${VERSAO_DO_FLUXO}', '${CONTATO}', 'n', 'completed'),
      ('${FICHAS.followup_enrollment[1]}', '${ORG}', '${FLUXO}', '${VERSAO_DO_FLUXO}', '${CONTATO_DA_ANA}', 'n', 'completed');
    insert into public.calendar_appointments (id, organization_id, contact_id, owner_user_id, title, starts_at, ends_at) values
      ('${FICHAS.appointment[0]}', '${ORG}', '${CONTATO}', '${BRUNO}', 'Do Bruno', now(), now() + interval '1 hour'),
      ('${FICHAS.appointment[1]}', '${ORG}', '${CONTATO_DA_ANA}', '${ANA}', 'Da Ana', now(), now() + interval '1 hour');
    insert into public.crm_tasks (id, organization_id, title, assigned_to) values
      ('${FICHAS.task[0]}', '${ORG}', 'Do Bruno', '${BRUNO}'), ('${FICHAS.task[1]}', '${ORG}', 'Da Ana', '${ANA}');
    insert into public.agent_inbox_items (id, organization_id, kind, ref_kind, ref_id, para_user_id, title) values
      ('${AVISO.daConversa}', '${ORG}', 'other', 'conversation', '${CONVERSA}', null, 'a conversa'),
      ('${AVISO.doCaso}', '${ORG}', 'other', 'agent_case', '${CASO}', null, 'o caso'),
      ('${AVISO.daProposta}', '${ORG}', 'other', 'proposal', '${PROPOSTA.doNegocio}', null, 'a proposta'),
      ('${AVISO.daPropostaDaAna}', '${ORG}', 'other', 'proposal', '${PROPOSTA.negocioDaAna}', null, 'a proposta da Ana'),
      ('${AVISO.daOrg}', '${ORG}', 'other', null, null, null, 'a organização'),
      ('${AVISO.daAna}', '${ORG}', 'other', 'task', '${id(101)}', '${ANA}', 'a tarefa da Ana'),
      ('${AVISO.doBruno}', '${ORG}', 'other', 'task', '${id(102)}', '${BRUNO}', 'a tarefa do Bruno'),
      ('${AVISO.conversaApagada}', '${ORG}', 'other', 'conversation', '${id(103)}', null, 'a conversa apagada'),
      ('${AVISO.pessoalDaConversa}', '${ORG}', 'other', 'conversation', '${CONVERSA}', '${ANA}', 'para a Ana, da conversa');
  `);
});

describe("controle: a premissa das leituras abaixo", () => {
  it("a Ana não enxerga a conversa nem o negócio; o Bruno e a gestora enxergam", () => {
    for (const [tabela, linha] of [["conversations", CONVERSA], ["crm_leads", NEGOCIO]] as const) {
      expect([ANA, BRUNO, GESTORA].map((q) => ve(q, tabela, linha))).toEqual([0, 1, 1]);
    }
  });
});

describe("casos", () => {
  it.each([["agent_cases", "id"], ["agent_case_events", "case_id"]])("%s segue a conversa", (tabela, coluna) => {
    expect([ANA, BRUNO, GESTORA].map((q) => ve(q, tabela, CASO, coluna))).toEqual([0, 1, 1]);
  });
});

describe("propostas", () => {
  it.each([["crm_proposals", "id"], ["crm_proposal_items", "proposal_id"]])(
    "%s segue o negócio; sem ele, a conversa; sem nenhum dos dois, é da organização",
    (tabela, coluna) => {
      const quem = (p: string) => [ANA, BRUNO, GESTORA, PLATAFORMA].map((q) => ve(q, tabela, p, coluna));
      expect(quem(PROPOSTA.doNegocio)).toEqual([0, 1, 1, 1]);
      expect(quem(PROPOSTA.daConversa)).toEqual([0, 1, 1, 1]);
      expect(quem(PROPOSTA.semVinculo)).toEqual([1, 1, 1, 1]);
      // A conversa é do Bruno e o negócio é da Ana: vale o negócio.
      expect(quem(PROPOSTA.negocioDaAna)).toEqual([1, 0, 1, 1]);
    },
  );

  it("o aviso da proposta segue o negócio", () => {
    expect([ANA, BRUNO, GESTORA].map((q) => ve(q, "agent_inbox_items", AVISO.daPropostaDaAna))).toEqual([1, 0, 1]);
  });

  it("a escrita segue a mesma régua", () => {
    const edita = (quem: string, p: string) =>
      writeCountAs(quem, `update public.crm_proposals set titulo = 'Editada' where id = '${p}'`);
    expect(edita(ANA, PROPOSTA.doNegocio)).toBe(0);
    expect(edita(BRUNO, PROPOSTA.doNegocio)).toBe(1);
    expect(edita(BRUNO, PROPOSTA.negocioDaAna)).toBe(0);
    // Gravar numa proposta que se vê não a leva para um negócio que não se vê.
    expect(() => writeCountAs(ANA, `update public.crm_proposals set lead_id = '${NEGOCIO}' where id = '${PROPOSTA.negocioDaAna}'`))
      .toThrow(/crm_proposal_lead_org_mismatch|row-level security/);
    expect(writeCountAs(ANA, `delete from public.crm_proposal_items where proposal_id = '${PROPOSTA.doNegocio}'`)).toBe(0);
    const cria = (quem: string, negocio: string) =>
      writeCountAs(quem, `insert into public.crm_proposals (organization_id, lead_id, contact_id, titulo, status)
        select '${ORG}', '${negocio}', '${CONTATO_DA_ANA}', 'Nova', 'rascunho'`);
    sql(`delete from public.crm_proposals where id = '${PROPOSTA.negocioDaAna}';`);
    // Quem recusa primeiro é o gatilho de organização, que lê com a sessão de quem cria.
    expect(() => cria(ANA, NEGOCIO)).toThrow(/crm_proposal_lead_org_mismatch|row-level security/);
    expect(cria(ANA, NEGOCIO_DA_ANA)).toBe(1);
  });
});

describe("avisos da Central", () => {
  const quem = (a: string) => [ANA, BRUNO, GESTORA].map((q) => ve(q, "agent_inbox_items", a));

  it("o que aponta para conversa, caso ou proposta segue o que aponta", () => {
    for (const a of [AVISO.daConversa, AVISO.doCaso, AVISO.daProposta]) expect(quem(a), a).toEqual([0, 1, 1]);
  });

  it("o que tem destinatário é só dele, e ainda segue a conversa", () => {
    expect(quem(AVISO.daAna)).toEqual([1, 0, 0]);
    expect(quem(AVISO.doBruno)).toEqual([0, 1, 0]);
    expect(quem(AVISO.pessoalDaConversa)).toEqual([0, 0, 0]);
  });

  it("o da organização e o da conversa que não existe mais seguem à vista de todos", () => {
    expect(quem(AVISO.daOrg)).toEqual([1, 1, 1]);
    expect(quem(AVISO.conversaApagada)).toEqual([1, 1, 1]);
  });

  /** Abre um aviso e diz quem o vê: Ana, Bruno e a gestora. */
  const quemVe = (tipo: string | null, ref: string | null, para: string | null = null) => {
    const texto = (v: string | null) => (v === null ? "null" : `'${v}'`);
    const aviso = lastLine(sql(`with a as (
      insert into public.agent_inbox_items (organization_id, kind, ref_kind, ref_id, para_user_id, title)
      values ('${ORG}', 'other', ${texto(tipo)}, ${texto(ref)}, ${texto(para)}, gen_random_uuid()::text) returning id) select id from a;`));
    return quem(aviso);
  };

  it.each(Object.entries(FICHAS))("%s: segue a ficha apontada", (tipo, [doBruno, daAna]) => {
    expect(quemVe(tipo, doBruno)).toEqual([0, 1, 1]);
    expect(quemVe(tipo, daAna)).toEqual([1, 0, 1]);
    // Destinatário: só ele, e ele vê mesmo com a ficha fora da sua vista.
    expect(quemVe(tipo, doBruno, ANA)).toEqual([1, 0, 0]);
    // Apagada: continua na lista, para ser resolvida.
    expect(quemVe(tipo, id(109))).toEqual([1, 1, 1]);
  });

  it("contato sem negócio nem conversa não tem dono a seguir: é de todos", () => {
    expect(quemVe("contact", CONTATO_SOLTO)).toEqual([1, 1, 1]);
  });

  it("os tipos da empresa são de todos; reserva de hotel e tipo que a policy não conhece, de manager ou acima", () => {
    for (const tipo of [...DA_EMPRESA, null]) expect(quemVe(tipo, id(109)), String(tipo)).toEqual([1, 1, 1]);
    for (const tipo of DA_GESTAO) expect(quemVe(tipo, id(109)), tipo).toEqual([0, 0, 1]);
    expect(quemVe("tipo_novo", id(109))).toEqual([0, 0, 1]);
    expect(quemVe("tipo_novo", null)).toEqual([0, 0, 1]);
    expect(quemVe("tipo_novo", id(109), ANA)).toEqual([1, 0, 0]);
  });

  // O recorte que `lerAvisosEmJanelas` aplica no servidor (`avisoVisivelPara`) é, para a gestora,
  // o que a sessão dela vê. Aviso de contato pessoal de outra pessoa fica fora (9795) e não está
  // neste cenário.
  it("a gestora alcança todo aviso da organização, menos o destinado a outra pessoa", () => {
    const daOrg = `select count(*) from public.agent_inbox_items where organization_id = '${ORG}'`;
    const pelaSessao = countAs(GESTORA, `${daOrg};`);
    expect(pelaSessao).toBeGreaterThan(5);
    expect(Number(sql(`${daOrg} and (para_user_id is null or para_user_id = '${GESTORA}');`))).toBe(pelaSessao);
    expect(Number(sql(`${daOrg};`))).toBeGreaterThan(pelaSessao);
  });

  it("todo tipo com destino na Central está classificado aqui", () => {
    const classificados = [...DA_EMPRESA, ...DA_GESTAO, ...Object.keys(FICHAS), "conversation", "agent_case", "proposal"];
    expect(Object.keys(REFERENCIAS_DE_AVISO).filter((t) => !classificados.includes(t))).toEqual([]);
  });

  it("a pergunta de existência responde só a quem é da organização", () => {
    const existe = (q: string, ref: string) =>
      countAs(q, `select public.fn_aviso_aponta_para_algo_que_existe('${ORG}', 'conversation', '${ref}')::int;`);
    expect([existe(ANA, CONVERSA), existe(ANA, id(103))]).toEqual([1, 0]);
    // Fora da organização a resposta é a mesma, exista ou não.
    expect([existe(PLATAFORMA, CONVERSA), existe(PLATAFORMA, id(103))]).toEqual([1, 1]);
  });

  it("a leitura por estado e data usa o índice: só a janela pedida passa pela policy", () => {
    const plano = sql(`set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${ANA}"}', false);
      set enable_seqscan = off; set enable_bitmapscan = off; set enable_sort = off;
      explain (costs off) select id from public.agent_inbox_items
       where organization_id = '${ORG}' and status = 'resolved' and created_at >= now() - interval '1 day'
       order by created_at desc limit 50;`);
    expect(plano).toMatch(/Index Scan using idx_agent_inbox_items_por_estado/);
    expect(plano).toMatch(/Index Cond: .*status.*created_at/);
    expect(plano).not.toMatch(/Sort/);
  });

  it("a sessão lê e não escreve", () => {
    for (const comando of ["INSERT", "UPDATE", "DELETE"]) {
      expect(sql(`select has_table_privilege('authenticated', 'public.agent_inbox_items', '${comando}');`)).toBe("f");
    }
  });
});

describe("o PDF da proposta", () => {
  const objetos = (bucket: string) => `select count(*) from storage.objects where bucket_id = '${bucket}' and name like '${ORG}/%';`;

  it("a sessão não o lê direto no Storage, em nenhum papel; a service role, que assina a URL, lê", () => {
    for (const quem of [ANA, BRUNO, GESTORA]) {
      expect(countAs(quem, objetos("propostas"))).toBe(0);
      // Controle: a mesma pessoa, na mesma tabela, lê o bucket aberto à organização.
      expect(countAs(quem, objetos("ai-policy"))).toBe(1);
    }
    expect(lastLine(sql(`set role service_role; ${objetos("propostas")}`))).toBe("1");
  });
});
