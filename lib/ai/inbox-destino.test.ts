import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { KIND_LABEL } from "./agent-inbox-copy";
import { POLITICAS_DE_AVISO, REFERENCIAS_DE_AVISO, resolverDestinosDosAvisos } from "./inbox-destino";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));
const ORG = "00000000-0000-4000-8000-000000000001";
const ID = "00000000-0000-4000-8000-000000000002";
const missing = "00000000-0000-4000-8000-000000000003";
const PIPELINE = "00000000-0000-4000-8000-000000000004";
const aviso = (kind = "handoff", ref_kind: string | null = "conversation", ref_id: string | null = ID) => ({ kind, ref_kind, ref_id });
/** O que a leitura autenticada devolve por negócio: nome (título) e etapa. */
type NegocioVivo = { nome: string | null; etapa: string | null };
function leitor(rows = [ID], falha = false, pipelineVisible = true, lojas: Record<string, NegocioVivo> = {}) {
  const queries: { table: string; org?: string; ids?: string[]; archived?: boolean }[] = [];
  const client = { from(table: string) {
    const q = { table } as typeof queries[number]; queries.push(q);
    const chain = {
      select: () => chain,
      eq: (key: string, value: string) => { expect(key).toBe("organization_id"); q.org = value; return chain; },
      in: (key: string, ids: string[]) => { expect(key).toBe("id"); q.ids = ids; return chain; },
      is: (key: string, value: null) => { expect([key, value]).toEqual(["archived_at", null]); q.archived = true; return chain; },
      then: (resolve: (data: unknown) => unknown) => Promise.resolve({ data: table === "crm_pipelines" ? pipelineVisible ? [{ id: PIPELINE }] : [] : rows.map(id => {
        const vivo = lojas[id];
        return { id, pipeline_id: PIPELINE, title: vivo?.nome ?? null, crm_stages: vivo?.etapa ? { name: vivo.etapa } : null };
      }), error: falha ? { message: "SECRET payload" } : null }).then(resolve),
    };
    return chain;
  } } as unknown as SupabaseClient;
  return { client, queries };
}
describe("destinos da Central", () => {
  it("o aviso de saúde/go-live do número (ref_kind number_health) leva a Conexões, para o admin", async () => {
    // O produtor (`lib/agent-engine/health/circuit.ts`) grava kind 'other' +
    // ref_kind 'number_health' + ref_id = id da conexão. Sem destino registrado
    // o botão caía em "Este contexto não está disponível para você".
    const l = leitor();
    const [admin] = await resolverDestinosDosAvisos(l.client, ORG, "admin", [aviso("other", "number_health")]);
    expect(admin?.destination).toMatchObject({ estado: "disponivel", href: "/app/connections", rotulo: "Revisar conexão" });
    expect(l.queries[0]).toMatchObject({ table: "channel_sessions", archived: true });
    const [agente] = await resolverDestinosDosAvisos(leitor().client, ORG, "agent", [aviso("other", "number_health")]);
    expect(agente?.destination.estado).toBe("sem_permissao");
    const [sumida] = await resolverDestinosDosAvisos(leitor([]).client, ORG, "admin", [aviso("other", "number_health")]);
    expect(sumida?.destination.estado).toBe("indisponivel");
  });
  it("o aviso da rotina dos trabalhadores leva a ela, só para a gestão, sem consultar tabela que a sessão não lê", async () => {
    for (const papel of ["manager", "agent"] as const) {
      const l = leitor([]);
      const [item] = await resolverDestinosDosAvisos(l.client, ORG, papel, [aviso("other", "trabalhadores_rotina")]);
      expect(item?.destination).toMatchObject(papel === "manager"
        ? { estado: "disponivel", href: `/app/trabalhadores/rotinas#rotina-${ID}`, rotulo: "Abrir a rotina" }
        : { estado: "sem_permissao" });
      const [mudanca] = await resolverDestinosDosAvisos(l.client, ORG, papel, [aviso("other", "trabalhadores_proposta")]);
      expect(mudanca?.destination).toMatchObject(papel === "manager"
        ? { estado: "disponivel", href: `/app/trabalhadores/propostas/${ID}`, rotulo: "Abrir a mudança" }
        : { estado: "sem_permissao" });
      expect(l.queries).toEqual([]);
    }
  });
  it("aviso Meet abre só compromisso visível ao agente e mantém os vetos do resolvedor", async () => {
    for (const [role, rows, failure, state] of [
      ["agent", [ID], false, "disponivel"],
      ["viewer", [ID], false, "sem_permissao"],
      ["agent", [], false, "indisponivel"],
      ["agent", [ID], true, "indisponivel"],
    ] as const) {
      const l = leitor([...rows], failure);
      const [item] = await resolverDestinosDosAvisos(l.client, ORG, role, [aviso("other", "appointment")]);
      expect(item?.destination.estado).toBe(state);
      if (state === "disponivel") expect(item?.destination).toMatchObject({ href: `/app/agenda?compromisso=${ID}`, rotulo: "Abrir compromisso" });
      else expect(item?.destination).not.toHaveProperty("href");
      expect(l.queries).toEqual(role === "viewer" ? [] : [{ table: "calendar_appointments", org: ORG, ids: [ID] }]);
    }
    const l = leitor();
    const [invalidPair] = await resolverDestinosDosAvisos(l.client, ORG, "admin", [aviso("handoff", "appointment")]);
    expect(invalidPair?.destination).not.toHaveProperty("href");
    expect(l.queries).toHaveLength(0);
  });
  it("toda categoria possui política", () => expect(Object.keys(POLITICAS_DE_AVISO).sort()).toEqual(Object.keys(KIND_LABEL).sort()));
  it.each([
    ["handoff", "conversation", `/app/inbox/${ID}`], ["job_dead", "conversation", `/app/inbox/${ID}`],
    ["handoff", "contact", `/app/contacts/${ID}`], ["other", "lead", `/app/pipelines/${PIPELINE}?lead=${ID}`],
    ["followup_dead", "followup_enrollment", `/app/ai/followups/enrollments/${ID}`],
    ["qr_rescan", "channel_session", "/app/connections"], ["conhecimento_nao_indexado", "ai_knowledge_source", "/app/ai/knowledge/sources"],
    ["other", "agenda_reminder_sender", "/app/settings/tenant/agenda"],
    ["other", "ai_provider_credential", "/app/ai/credentials"],
    // O caso aberto na Central, na hora (`lib/escalacao/caso-na-central.handler.ts`).
    ["other", "agent_case", `/app/ai/cases?caso=${ID}`],
    // Doc 301 = B: o run em que a automação segurou o que fala com o cliente.
    ["other", "automation_rule_run", "/app/webhooks?aba=atividade"],
    ["other", "org_memory_entry", "/app/ai/memory"],
  ])("%s/%s abre somente contexto real", async (kind, ref, href) => {
    const l = leitor(); const [item] = await resolverDestinosDosAvisos(l.client, ORG, "admin", [aviso(kind, ref)]);
    expect(item?.destination).toMatchObject({ estado: "disponivel", href });
    expect(l.queries[0]?.org).toBe(ORG);
    if (ref === "channel_session") expect(l.queries[0]?.archived).toBe(true);
  });
  it("consulta por tipo e deduplica IDs, não N+1", async () => {
    const l = leitor();
    await resolverDestinosDosAvisos(l.client, ORG, "agent", [...Array.from({ length: 150 }, () => aviso()), aviso("handoff", "contact")]);
    expect(l.queries).toEqual([{ table: "conversations", org: ORG, ids: [ID] }, { table: "contacts", org: ORG, ids: [ID] }]);
  });
  it("negócio sem funil visível não abre coleção genérica ou outro tenant", async () => {
    const l = leitor([ID], false, false);
    const [item] = await resolverDestinosDosAvisos(l.client, ORG, "agent", [aviso("other", "lead")]);
    expect(item?.destination.estado).toBe("indisponivel");
    expect(l.queries).toEqual([{ table: "crm_leads", org: ORG, ids: [ID] }, { table: "crm_pipelines", org: ORG, ids: [PIPELINE] }]);
  });
  it.each(["agent", "manager"] as const)("%s não recebe conexão admin", async role => {
    const l = leitor(); const [item] = await resolverDestinosDosAvisos(l.client, ORG, role, [aviso("qr_rescan", "channel_session")]);
    expect(item?.destination.estado).toBe("sem_permissao"); expect(l.queries).toHaveLength(0);
  });
  it("manager recebe uso/acervo e agent apenas orientação", async () => {
    for (const role of ["agent", "manager"] as const) {
      const items = await resolverDestinosDosAvisos(leitor().client, ORG, role, [aviso("budget_warning", "ai_budget", ORG), aviso("conhecimento_nao_indexado", "ai_knowledge_source")]);
      expect(items.map(i => i.destination.estado)).toEqual(Array(2).fill(role === "agent" ? "sem_permissao" : "disponivel"));
    }
  });
  it.each([null, "not-a-uuid", missing])("ref %s não vira URL", async id => {
    const [item] = await resolverDestinosDosAvisos(leitor().client, ORG, "agent", [aviso("handoff", "conversation", id)]);
    expect(item?.destination.estado).toBe("indisponivel"); expect(item?.destination).not.toHaveProperty("href");
  });
  it("zero linhas RLS, removido e erro são indistinguíveis; diagnóstico sanitizado", async () => {
    const denied = await resolverDestinosDosAvisos(leitor([]).client, ORG, "agent", [aviso()]);
    const error = await resolverDestinosDosAvisos(leitor([ID], true).client, ORG, "agent", [aviso()]);
    expect(error).toEqual(denied);
    expect(logger.warn).toHaveBeenLastCalledWith(expect.any(String), { referencia: "conversation", quantidade: 1 });
  });
  it.each(["budget_exceeded", "risk_backlog_seeded", "reactivation_expired"])("%s aceita apenas org ativa", async kind => {
    const ref = kind === "budget_exceeded" ? "ai_budget" : "organization";
    const items = await resolverDestinosDosAvisos(leitor().client, ORG, "admin", [aviso(kind, ref, ORG), aviso(kind, ref, ID)]);
    expect(items[0]?.destination.estado).toBe("disponivel"); expect(items[1]?.destination.estado).toBe("indisponivel");
  });
  it("reactivation_expired com ref_kind lead abre o negócio diretamente para quem enxerga", async () => {
    const [agente] = await resolverDestinosDosAvisos(leitor().client, ORG, "agent", [aviso("reactivation_expired", "lead", ID)]);
    expect(agente?.destination).toEqual({ estado: "disponivel", rotulo: "Abrir negócio", href: `/app/pipelines/${PIPELINE}?lead=${ID}` });
    const [viewer] = await resolverDestinosDosAvisos(leitor().client, ORG, "viewer", [aviso("reactivation_expired", "lead", ID)]);
    expect(viewer?.destination.estado).toBe("sem_permissao");
    const [oculta] = await resolverDestinosDosAvisos(leitor([]).client, ORG, "agent", [aviso("reactivation_expired", "lead", ID)]);
    expect(oculta?.destination.estado).toBe("indisponivel");
  });
  it("kind/ref desconhecidos, pares inválidos e URLs arbitrárias falham fechados", async () => {
    const l = leitor(); const items = await resolverDestinosDosAvisos(l.client, ORG, "admin", [aviso("novo"), aviso("handoff", "https://evil.test"), aviso("handoff", "channel_session"), aviso("__proto__"), aviso("other", "__proto__")]);
    expect(items.every(i => !("href" in i.destination))).toBe(true); expect(l.queries).toHaveLength(0);
  });
  it("referências técnicas não inventam tela; modelos sem ID abrem canal Parceiro", async () => {
    const items = await resolverDestinosDosAvisos(leitor().client, ORG, "admin", [aviso("job_dead", "job_queue"), aviso("channel_template_review", null, null), aviso("contact_proposal_expired", "organization", ORG)]);
    expect(items[0]?.destination.estado).toBe("sem_destino");
    expect(items[1]?.destination).toMatchObject({ href: "/app/connections?aba=parceiro&sub=templates", orientacao: expect.stringContaining("não identifica") });
    expect(items[2]?.destination.estado).toBe("sem_destino");
  });
  it("reativação leva ao Inbox sem referência, e só para quem atende", async () => {
    const [agente] = await resolverDestinosDosAvisos(leitor().client, ORG, "agent", [aviso("org_reativada", null, null)]);
    expect(agente?.destination).toEqual({
      estado: "disponivel",
      href: "/app/inbox",
      rotulo: "Abrir o Inbox",
      orientacao: POLITICAS_DE_AVISO.org_reativada.orientacao,
    });
    const [leitura] = await resolverDestinosDosAvisos(leitor().client, ORG, "viewer", [aviso("org_reativada", null, null)]);
    expect(leitura?.destination.estado).toBe("sem_permissao");
    // O contrato com o SQL: o item nasce SEM referência. Com `organization`, ele não abre o Inbox.
    const [comRef] = await resolverDestinosDosAvisos(leitor().client, ORG, "agent", [aviso("org_reativada", "organization", ORG)]);
    expect(comRef?.destination.estado).toBe("indisponivel");
  });

  it("o aviso do Jev leva à conversa como 'Abrir a conversa' — e só para quem a enxerga", async () => {
    for (const kind of ["jev_pedido_de_humano", "jev_parar_de_receber"]) {
      const [visivel] = await resolverDestinosDosAvisos(leitor().client, ORG, "agent", [aviso(kind)]);
      expect(visivel?.destination, kind).toEqual({ estado: "disponivel", rotulo: "Abrir a conversa", href: `/app/inbox/${ID}` });
      // A RLS da conversa decide: fora do alcance de quem lê, nem o link.
      const [oculta] = await resolverDestinosDosAvisos(leitor([]).client, ORG, "agent", [aviso(kind)]);
      expect(oculta?.destination.estado, kind).toBe("indisponivel");
    }
  });
  it("apresentação do catálogo interrompida (other → conversa) abre a conversa só para quem a enxerga", async () => {
    const [admin] = await resolverDestinosDosAvisos(leitor().client, ORG, "admin", [aviso("other", "conversation")]);
    expect(admin?.destination).toEqual({ estado: "disponivel", rotulo: "Abrir conversa", href: `/app/inbox/${ID}` });
    // Fora do alcance da RLS de quem lê: nem o link, nem a existência.
    const [oculta] = await resolverDestinosDosAvisos(leitor([]).client, ORG, "agent", [aviso("other", "conversation")]);
    expect(oculta?.destination.estado).toBe("indisponivel");
    const [viewer] = await resolverDestinosDosAvisos(leitor().client, ORG, "viewer", [aviso("other", "conversation")]);
    expect(viewer?.destination.estado).toBe("sem_permissao");
  });

  it("teto de IA do PLANO leva o admin à tela do plano, e só com a org ativa", async () => {
    // Sem "plano" na lista de refs, o item virava "Este contexto não está
    // disponível para você" — a frase falsa na parada mais cara do produto.
    const [admin, outraOrg] = await resolverDestinosDosAvisos(leitor().client, ORG, "admin", [
      aviso("budget_exceeded", "plano", ORG),
      aviso("budget_exceeded", "plano", ID),
    ]);
    expect(admin?.destination).toEqual({
      estado: "disponivel",
      href: "/app/settings/billing",
      rotulo: "Abrir plano e cobrança",
    });
    expect(outraOrg?.destination.estado).toBe("indisponivel");
    const [gestor] = await resolverDestinosDosAvisos(leitor().client, ORG, "manager", [
      aviso("budget_exceeded", "plano", ORG),
    ]);
    expect(gestor?.destination.estado).toBe("sem_permissao");
  });

  it("aviso da cobrança leva o admin a Plano e cobrança, com ou sem referência", async () => {
    const [daRegua, doTetoDeIa, deOutraOrg] = await resolverDestinosDosAvisos(leitor().client, ORG, "admin", [
      aviso("cobranca", null, null),
      aviso("cobranca", "plano", ORG),
      aviso("cobranca", "plano", ID),
    ]);
    expect(daRegua?.destination).toEqual({
      estado: "disponivel",
      href: "/app/settings/billing",
      rotulo: "Abrir plano e cobrança",
      orientacao: POLITICAS_DE_AVISO.cobranca.orientacao,
    });
    expect(doTetoDeIa?.destination).toEqual({
      estado: "disponivel",
      href: "/app/settings/billing",
      rotulo: "Abrir plano e cobrança",
    });
    expect(deOutraOrg?.destination.estado).toBe("indisponivel");
    // Plano é assunto do admin: o gestor vê o aviso e é mandado a quem administra.
    const [gestor] = await resolverDestinosDosAvisos(leitor().client, ORG, "manager", [aviso("cobranca", null, null)]);
    expect(gestor?.destination.estado).toBe("sem_permissao");
  });

  it("envio preso representa uma conversa, não todas", async () => {
    const [item] = await resolverDestinosDosAvisos(leitor().client, ORG, "agent", [aviso("message_send_stuck")]);
    expect(item?.destination).toMatchObject({ rotulo: "Abrir uma conversa afetada" });
  });
  it("textos dinâmicos do catálogo e fallbacks têm espanhol", async () => {
    const textos = new Set<string>(Object.values(REFERENCIAS_DE_AVISO).map(a => a.rotulo));
    for (const [kind, p] of Object.entries(POLITICAS_DE_AVISO)) {
      textos.add(p.orientacao);
      for (const papel of ["agent", "admin"] as const) {
        const items = await resolverDestinosDosAvisos(leitor().client, ORG, papel, [
          aviso(kind, null, null), aviso(kind, "conversation", missing),
          ...p.refs.map(ref => aviso(kind, ref, ref === "organization" || ref === "ai_budget" || ref === "plano" ? ORG : ID)),
        ]);
        for (const { destination } of items) {
          if (destination.orientacao) textos.add(destination.orientacao);
          if (destination.estado === "disponivel") textos.add(destination.rotulo);
        }
      }
    }
    const [unknown] = await resolverDestinosDosAvisos(leitor().client, ORG, "agent", [aviso("new-kind")]);
    if (unknown?.destination.orientacao) textos.add(unknown.destination.orientacao);
    for (const texto of textos) expect(DICIONARIO[texto]?.es, texto).toBeTruthy();
  });
});

describe("aviso de negócio parado resolve nome e etapa AO VIVO (#5238, LGPD)", () => {
  const LEAD_A = ID;
  const LEAD_B = "00000000-0000-4000-8000-000000000005";
  const LEAD_C = "00000000-0000-4000-8000-000000000006";
  /** O que o produtor grava: SÓ ids. Nome e etapa não existem no aviso. */
  const citados = [{ id: LEAD_A }, { id: LEAD_B }, { id: LEAD_C }];
  const lojas: Record<string, NegocioVivo> = {
    [LEAD_A]: { nome: "Empresa Alpha", etapa: "Em negociação" },
    [LEAD_B]: { nome: "Empresa Beta", etapa: "Proposta enviada" },
    [LEAD_C]: { nome: "Empresa Gama", etapa: null },
  };

  it("um negócio só leva direto a ele e o título nasce com nome e etapa da leitura", async () => {
    const l = leitor([LEAD_A], false, true, lojas);
    const [item] = await resolverDestinosDosAvisos(l.client, ORG, "agent", [
      { kind: "reactivation_expired", ref_kind: "lead", ref_id: LEAD_A, negocios: [citados[0]], title: "Decida sobre um negócio parado — a sugestão de retomar venceu" },
    ]);
    expect(item?.destination).toMatchObject({
      estado: "disponivel",
      rotulo: "Abrir negócio",
      href: `/app/pipelines/${PIPELINE}?lead=${LEAD_A}`,
    });
    const destino = item?.destination;
    expect(destino?.estado === "disponivel" ? destino.negocios : []).toEqual([
      { id: LEAD_A, nome: "Empresa Alpha", etapa: "Em negociação", href: `/app/pipelines/${PIPELINE}?lead=${LEAD_A}` },
    ]);
    // Mesmo texto de antes da troca, montado com o dado lido agora.
    expect(item?.title).toBe("Decida sobre «Empresa Alpha» na etapa «Em negociação» — a sugestão de retomar venceu");
  });

  it("agrupado lista cada negócio com nome, etapa e o PRÓPRIO link", async () => {
    const l = leitor([LEAD_A, LEAD_B, LEAD_C], false, true, lojas);
    const [item] = await resolverDestinosDosAvisos(l.client, ORG, "agent", [
      { kind: "reactivation_expired", ref_kind: "organization", ref_id: ORG, negocios: citados, title: "Decida sobre 3 negócios parados — a sugestão de retomar venceu" },
    ]);
    expect(item?.destination).toMatchObject({ estado: "disponivel", rotulo: "Abrir Radar", href: "/app/radar" });
    const destino = item?.destination;
    expect(destino?.estado === "disponivel" ? destino.negocios : []).toEqual([
      { id: LEAD_A, nome: "Empresa Alpha", etapa: "Em negociação", href: `/app/pipelines/${PIPELINE}?lead=${LEAD_A}` },
      { id: LEAD_B, nome: "Empresa Beta", etapa: "Proposta enviada", href: `/app/pipelines/${PIPELINE}?lead=${LEAD_B}` },
      { id: LEAD_C, nome: "Empresa Gama", etapa: null, href: `/app/pipelines/${PIPELINE}?lead=${LEAD_C}` },
    ]);
    expect(item?.title).toBe("Decida sobre 3 negócios parados — a sugestão de retomar venceu");
    // A conferência é a MESMA do `ref_kind='lead'`: os ids citados passam pela
    // leitura autenticada, não entram por confiança no texto do aviso.
    expect(l.queries.some((q) => q.table === "crm_leads" && q.ids?.includes(LEAD_B))).toBe(true);
  });

  it("depois da anonimização do titular o aviso mostra o rótulo, nunca o nome original", async () => {
    // É o efeito da cascata (`fn_lgpd_cascade_redact_contact`, passo 5): o
    // `crm_leads.title` já é o rótulo. O aviso não guarda cópia — então não há
    // de onde o nome original voltar.
    const anonimizado = { [LEAD_A]: { nome: "Cliente Anonimizado #a1b2c3d4", etapa: "Em negociação" } };
    const [item] = await resolverDestinosDosAvisos(leitor([LEAD_A], false, true, anonimizado).client, ORG, "agent", [
      { kind: "reactivation_expired", ref_kind: "lead", ref_id: LEAD_A, negocios: [citados[0]], title: "Decida sobre um negócio parado — a sugestão de retomar venceu" },
    ]);
    const destino = item?.destination;
    expect(destino?.estado === "disponivel" ? destino.negocios : []).toEqual([
      { id: LEAD_A, nome: "Cliente Anonimizado #a1b2c3d4", etapa: "Em negociação", href: `/app/pipelines/${PIPELINE}?lead=${LEAD_A}` },
    ]);
    expect(item?.title).toContain("Cliente Anonimizado #a1b2c3d4");
    expect(JSON.stringify(item)).not.toContain("Empresa Alpha");
  });

  it("renomear o negócio muda o que a Central mostra sem reescrever o aviso", async () => {
    const avisoGravado = { kind: "reactivation_expired", ref_kind: "lead", ref_id: LEAD_A, negocios: [citados[0]], title: "Decida sobre um negócio parado — a sugestão de retomar venceu" };
    const [antes] = await resolverDestinosDosAvisos(leitor([LEAD_A], false, true, lojas).client, ORG, "agent", [avisoGravado]);
    const [depois] = await resolverDestinosDosAvisos(
      leitor([LEAD_A], false, true, { [LEAD_A]: { nome: "Alpha Empreendimentos", etapa: "Negociação" } }).client,
      ORG, "agent", [avisoGravado],
    );
    expect(antes?.title).toContain("Empresa Alpha");
    expect(depois?.title).toContain("Alpha Empreendimentos");
    expect(depois?.title).toContain("Negociação");
    // O aviso lido é o MESMO objeto: nada gravado mudou.
    expect(avisoGravado).toEqual({ kind: "reactivation_expired", ref_kind: "lead", ref_id: LEAD_A, negocios: [citados[0]], title: "Decida sobre um negócio parado — a sugestão de retomar venceu" });
  });

  it("linha antiga com nome gravado no jsonb e no título não exibe o nome guardado", async () => {
    // Aviso gravado pela versão anterior deste PR, antes da troca.
    const legado = {
      kind: "reactivation_expired",
      ref_kind: "lead",
      ref_id: LEAD_A,
      negocios: [{ id: LEAD_A, nome: "Empresa Alpha", etapa: "Em negociação" }],
      title: "Decida sobre «Empresa Alpha» na etapa «Em negociação» — a sugestão de retomar venceu",
    };
    const anonimizado = { [LEAD_A]: { nome: "Cliente Anonimizado #a1b2c3d4", etapa: "Em negociação" } };
    const [item] = await resolverDestinosDosAvisos(leitor([LEAD_A], false, true, anonimizado).client, ORG, "agent", [legado]);
    expect(item?.title).toContain("Cliente Anonimizado #a1b2c3d4");
    expect(JSON.stringify(item)).not.toContain("Empresa Alpha");
  });

  it("aviso de um negócio só, gravado antes de `negocios` existir, é nomeado pelo ref_id", async () => {
    const [item] = await resolverDestinosDosAvisos(leitor([LEAD_A], false, true, lojas).client, ORG, "agent", [
      { kind: "reactivation_expired", ref_kind: "lead", ref_id: LEAD_A, negocios: [], title: "Decida sobre «Empresa Alpha» — a sugestão de retomar venceu" },
    ]);
    expect(item?.title).toBe("Decida sobre «Empresa Alpha» na etapa «Em negociação» — a sugestão de retomar venceu");
  });

  it("negócio fora do alcance da sessão não vira link nem vaza no título", async () => {
    const l = leitor([LEAD_A], false, true, lojas); // B e C não voltam da leitura autenticada
    const [item] = await resolverDestinosDosAvisos(l.client, ORG, "agent", [
      { kind: "reactivation_expired", ref_kind: "organization", ref_id: ORG, negocios: citados, title: "Decida sobre 3 negócios parados — a sugestão de retomar venceu" },
    ]);
    const destino = item?.destination;
    expect(destino?.estado === "disponivel" ? destino.negocios : []).toEqual([
      { id: LEAD_A, nome: "Empresa Alpha", etapa: "Em negociação", href: `/app/pipelines/${PIPELINE}?lead=${LEAD_A}` },
    ]);
    expect(item?.title).toBe("Decida sobre «Empresa Alpha» na etapa «Em negociação» — a sugestão de retomar venceu");
  });

  it("sem nenhum negócio visível o título cai no genérico SEM nome", async () => {
    const [item] = await resolverDestinosDosAvisos(leitor([], false, true, lojas).client, ORG, "agent", [
      { kind: "reactivation_expired", ref_kind: "organization", ref_id: ORG, negocios: citados, title: "Decida sobre 3 negócios parados — a sugestão de retomar venceu" },
    ]);
    expect(item?.title).toBe("Decida sobre um negócio parado — a sugestão de retomar venceu");
    expect(JSON.stringify(item)).not.toContain("Empresa");
  });

  it("lista corrompida no banco não derruba o destino do aviso", async () => {
    const [item] = await resolverDestinosDosAvisos(leitor().client, ORG, "agent", [
      { kind: "reactivation_expired", ref_kind: "organization", ref_id: ORG, negocios: [{ id: "não-é-uuid" }] },
    ]);
    expect(item?.destination).toMatchObject({ estado: "disponivel", rotulo: "Abrir Radar" });
    const destino = item?.destination;
    expect(destino?.estado === "disponivel" ? destino.negocios : undefined).toBeUndefined();
  });
});

it('reparo do agente legado tem destino tipado somente para admin e entidade visível',async()=>{
 const item=aviso('other','ai_agent');
 const [admin]=await resolverDestinosDosAvisos(leitor().client,ORG,'admin',[item]);
 expect(admin?.destination).toMatchObject({estado:'disponivel',href:`/app/ai/agents/${ID}`});
 for(const role of ['viewer','agent','manager'] as const){
  const [denied]=await resolverDestinosDosAvisos(leitor().client,ORG,role,[item]);
  expect(denied?.destination.estado).toBe('sem_permissao');
 }
 const [foreign]=await resolverDestinosDosAvisos(leitor([]).client,ORG,'admin',[item]);
 expect(foreign?.destination.estado).toBe('indisponivel');
});
