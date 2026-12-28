/**
 * GET /api/v1/pipelines/[id]/board
 *
 * Returns the full board snapshot for the Kanban: pipeline metadata + active
 * stages (ordered by position) + open leads (excluding archived). All RLS-
 * filtered to the caller's org via cookie session.
 *
 * Leitura por JANELA (#4321, passo 2): com `?limite=` (e `?cursor=` para a
 * página seguinte) a rota lê um PEDAÇO do funil no banco, na ordem declarada
 * `(position_in_stage, id)`, e o envelope devolve `meta.cursor`/`meta.has_more`.
 * Sem esses parâmetros nada muda: a rota lê como sempre leu. O desenho está em
 * `lib/kanban/paginacao-do-quadro.ts`; as réguas, em `route-janela.test.ts`.
 *
 * Why this exists: previously useBoard hit supabase-js directly from the
 * browser. The auth cookie is httpOnly, which the browser Supabase client
 * cannot read — auth.uid() came back null and RLS dropped the pipeline row,
 * surfacing as PostgREST "Cannot coerce result to a single JSON object"
 * (PGRST116). Routing through the API ensures the server-side cookie reader
 * runs, same as every other authed query.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import type { SupabaseClient } from "@supabase/supabase-js";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import { loadAuthUser } from "@/lib/auth/server";
import { supportWriteError } from "@/lib/impersonate/support";
import { extractBearer } from "@/lib/mcp/auth";
import { moduloSemContato, redigirContatoParaModulo } from "@/lib/modulo/redigir-contato";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  roteiaProximasAcoes,
  type EstadoDoContato,
  type PropostaAmbigua,
} from "@/lib/leads/next-action";
import type { LeadCandidate } from "@/lib/leads/active-lead";
import {
  anexarDadosDoContato,
  anexarNomeDoContato,
  type LinhaDoContatoNoQuadro,
  type NomeDoContatoNoQuadro,
} from "@/lib/kanban/dados-do-contato";
import {
  anexarAnexosAosNegocios,
  type LinhaDoAnexoNoQuadro,
} from "@/lib/kanban/anexos-no-card";
import { camposDeArquivoDoNegocio } from "@/lib/leads/campos-do-funil";
import {
  filtroDepoisDoCursor,
  janelaDoQuadroSchema,
  lerCursorDoQuadro,
  lerJanela,
} from "@/lib/kanban/paginacao-do-quadro";
import { diasDeRecorte, recortaEncerradosAntigos } from "@/lib/kanban/recorte-de-encerrados";
import { anexarTarefasAosNegocios, type LinhaDaTarefaNoQuadro } from "@/lib/kanban/tarefas-no-quadro";
import { withOwnerUserNames } from "@/lib/kanban/nome-do-dono";
import { empresaNoCardLigada } from "@/lib/kanban/empresa-no-card-ligada";
import {
  anexarEmpresaDoContato,
  type ContatoComEmpresa,
  type EmpresaDoQuadro,
  type VinculoDaPessoa,
} from "@/lib/kanban/empresa-no-card";
import { logger } from "@/lib/logger";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginado, lerPaginadoEmLotes } from "@/lib/supabase/pagina";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { BoardData, Pipeline, Stage } from "@/lib/kanban/types";
import type { Lead } from "@/lib/types/leads";
import { CAMPOS_DE_FATURACAO } from "@/lib/leads/faturacao";
import { ocultarProvaMetaNaResposta } from "@/lib/leads/prova-meta-lead-submitted";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

/**
 * Anexa a identidade do agente dono (nome + versão publicada) aos leads que têm
 * `owner_kind='ai'`.
 *
 * **Sem filtro de `is_active`/`archived_at` de propósito.** Quem é o dono é
 * pergunta de EXIBIÇÃO e vale para qualquer agente: desativar um bot não pode
 * transformar os negócios dele em cards anônimos. A lista de agentes que PODEM
 * receber um lead (o picker, `/api/v1/ai/agents/assignable`) é outra pergunta e
 * lá os filtros estão certos.
 *
 * `organization_id` é filtrado explicitamente — vem do pipeline já validado pela
 * RLS do caller, nunca do body.
 */
async function withOwnerAgents(
  supabase: SupabaseClient,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  const agentIds = [
    ...new Set(
      leads
        .filter((l) => l.owner_kind === "ai" && l.owner_agent_id)
        .map((l) => l.owner_agent_id as string),
    ),
  ];
  if (agentIds.length === 0) return { leads, error: null };

  const { data: agents, error: agentsErr } = await supabase
    .from("ai_agents")
    .select("id, name, published_version_id")
    .eq("organization_id", organizationId)
    .in("id", agentIds);
  if (agentsErr) return { leads, error: agentsErr.message };

  const agentRows = (agents ?? []) as Array<{
    id: string;
    name: string;
    published_version_id: string | null;
  }>;

  const publishedIds = agentRows
    .map((a) => a.published_version_id)
    .filter((v): v is string => !!v);
  const versionById = new Map<string, number>();
  if (publishedIds.length > 0) {
    const { data: versions, error: versionsErr } = await supabase
      .from("ai_agent_versions")
      .select("id, version_number")
      .eq("organization_id", organizationId)
      .in("id", publishedIds);
    if (versionsErr) return { leads, error: versionsErr.message };
    for (const v of (versions ?? []) as Array<{ id: string; version_number: number }>) {
      versionById.set(v.id, v.version_number);
    }
  }

  const byId = new Map(agentRows.map((a) => [a.id, a]));
  return {
    leads: leads.map((lead) => {
      if (lead.owner_kind !== "ai" || !lead.owner_agent_id) return lead;
      const agent = byId.get(lead.owner_agent_id);
      if (!agent) return lead;
      return {
        ...lead,
        owner_agent: {
          id: agent.id,
          name: agent.name,
          version_number: agent.published_version_id
            ? (versionById.get(agent.published_version_id) ?? null)
            : null,
        },
      };
    }),
    error: null,
  };
}

/**
 * Anexa a próxima ação proposta pelo agente aos leads que a receberam.
 *
 * Os candidatos são buscados por CONTATO na org inteira, e não só neste
 * pipeline: `resolveActiveLeadForContact` precisa enxergar todos os negócios
 * abertos da pessoa para poder chamar de ambíguo o que é ambíguo. Recortando a
 * lista por pipeline, dois negócios ambíguos em boards diferentes apareceriam
 * como um único negócio em cada board, e os dois exibiriam a mesma proposta.
 */
/**
 * Abre um item de caixa por proposta sem dono — no máximo um por contato.
 *
 * Deduplicado por (kind, ref_id, status='open') porque o board é lido a cada
 * refresh: sem isto, um contato ambíguo produziria um item por render até a
 * caixa virar ruído e ninguém mais olhar.
 *
 * Falha aqui NÃO derruba o board: o aviso é importante, mas menos que a tela
 * abrir. O erro sobe para o Sentry pelo caminho normal de exceção não tratada
 * do handler — o que não pode é o usuário perder o board por causa do aviso.
 */
async function avisaAmbiguas(
  organizationId: string,
  ambiguas: PropostaAmbigua[],
): Promise<void> {
  if (ambiguas.length === 0) return;

  // A Central é escrita só pelo servidor; a organização é a do funil já lido pela RLS.
  const admin = createAdminClient();

  const { data: jaAbertos } = await buscaEmLotes(
    ambiguas.map((a) => a.contact_id),
    (lote) =>
      admin
        .from("agent_inbox_items")
        .select("ref_id")
        .eq("organization_id", organizationId)
        .eq("kind", "next_action_ambiguous")
        .eq("status", "open")
        .in("ref_id", lote),
  );
  const abertos = new Set(
    ((jaAbertos ?? []) as Array<{ ref_id: string }>).map((r) => r.ref_id),
  );

  const novos = ambiguas
    .filter((a) => !abertos.has(a.contact_id))
    .map((a) => ({
      organization_id: organizationId,
      kind: "next_action_ambiguous",
      severity: "warn",
      title: `A IA propôs uma próxima ação, mas o contato tem ${a.candidateIds.length} negócios abertos`,
      body: `Proposta: "${a.texto}". Escolha a qual negócio ela pertence — o sistema não adivinha para não executar no negócio errado.`,
      ref_kind: "contact",
      ref_id: a.contact_id,
      status: "open",
    }));
  if (novos.length === 0) return;

  await admin.from("agent_inbox_items").insert(novos);
}

/**
 * Anexa o score aos leads que o têm — LEFT JOIN, nunca INNER.
 *
 * Score ausente é estado legítimo (sinal insuficiente, cenário 17). Um INNER
 * apagaria do quadro justamente os leads sem sinal, que são os que mais
 * precisam de atenção humana — o oposto do que o produto existe para fazer.
 *
 * A faixa vem PERSISTIDA e é entregue como está: recalculá-la aqui (ou na UI)
 * ignoraria a histerese e devolveria o card piscando na fronteira, no único
 * lugar onde o CHECK de coerência não alcança.
 */
async function withScores(
  supabase: SupabaseClient,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  if (leads.length === 0) return { leads, error: null };

  const { data, error } = await buscaEmLotes(
    leads.map((l) => l.id),
    (lote) =>
      supabase
        .from("crm_lead_scores")
        .select(
          "lead_id, ai_probability, ai_probability_reason, ai_probability_band, ai_probability_evidence, ai_probability_at",
        )
        .eq("organization_id", organizationId)
        .in("lead_id", lote),
  );
  if (error) return { leads, error: error.message };

  const porLead = new Map<string, NonNullable<Lead["score"]>>();
  for (const row of (data ?? []) as Array<{
    lead_id: string;
    ai_probability: number | string | null;
    ai_probability_reason: string | null;
    ai_probability_band: string | null;
    ai_probability_evidence: { factors?: unknown } | null;
    ai_probability_at: string | null;
  }>) {
    // `numeric` chega como string no supabase-js; `null` continua null — e a
    // diferença entre null e 0 é justamente o que não pode se perder aqui.
    if (row.ai_probability === null || row.ai_probability_band === null) continue;
    const factors = Array.isArray(row.ai_probability_evidence?.factors)
      ? (row.ai_probability_evidence.factors as NonNullable<Lead["score"]>["factors"])
      : [];
    porLead.set(row.lead_id, {
      probability: Number(row.ai_probability),
      reason: row.ai_probability_reason ?? "",
      band: row.ai_probability_band as NonNullable<Lead["score"]>["band"],
      factors,
      at: row.ai_probability_at,
    });
  }

  return {
    leads: leads.map((lead) => {
      const score = porLead.get(lead.id);
      return score ? { ...lead, score } : lead;
    }),
    error: null,
  };
}

/**
 * Anexa a conversa mais recente do contato — o atalho do quadro para o inbox.
 *
 * LEFT, como o score: lead sem contato (criado à mão, vindo de webhook) e
 * contato sem conversa são estados normais, e sumir com esses cards do quadro
 * seria esconder justamente os que ninguém atendeu ainda.
 *
 * A MAIS RECENTE por contato, não todas: o card mostra uma linha, e escolher na
 * UI exigiria trazer o histórico inteiro de cada lead para descartar quase tudo.
 *
 * Ordena por `last_message_at` e fica com a primeira de cada contato — as
 * conversas já vêm ordenadas, então o primeiro visto é o mais recente.
 *
 * A MESMA consulta traz os marcadores de TODAS as conversas do contato
 * (`conversation_tags`, a terceira caixa — decisão do dono, doc 40, 19/09).
 * Aqui e não numa função própria porque ela já lê cada conversa do contato:
 * uma coluna a mais custa bytes; outra consulta com a mesma lista de ids na URL
 * custaria outra ida ao banco por quadro aberto.
 */
async function withConversas(
  supabase: SupabaseClient,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null; truncado: boolean }> {
  const contactIds = [...new Set(leads.map((l) => l.contact_id).filter((c): c is string => !!c))];
  if (contactIds.length === 0) return { leads, error: null, truncado: false };

  type BoardConversation = {
    id: string;
    contact_id: string;
    last_message_preview: string | null;
    last_message_at: string | null;
    unread_count_for_assignee: number | null;
    tags: string[] | null;
    channel_session_id: string | null;
  };
  // A batch of 100 contacts can exceed the PostgREST row limit across channels.
  // Read every page for tags and break timestamp ties so the first preview is stable.
  const { linhas, truncado, erro } = await lerPaginadoEmLotes<BoardConversation>(
    contactIds,
    (lote, inicio, fim, contar) =>
      supabase
        .from("conversations")
        .select(
          "id, contact_id, last_message_preview, last_message_at, unread_count_for_assignee, tags, channel_session_id",
          contar ? { count: "exact" } : undefined,
        )
        .eq("organization_id", organizationId)
        .in("contact_id", lote)
        .order("last_message_at", { ascending: false, nullsFirst: false })
        .order("id")
        .range(inicio, fim),
  );
  if (erro) return { leads, error: erro, truncado: false };

  const porContato = new Map<string, NonNullable<Lead["conversa"]>>();
  const marcadoresPorContato = new Map<string, Set<string>>();
  for (const row of linhas) {
    // Os marcadores somam TODAS as conversas; a linha do card é só a mais recente.
    for (const tag of row.tags ?? []) {
      const doContato = marcadoresPorContato.get(row.contact_id) ?? new Set<string>();
      doContato.add(tag);
      marcadoresPorContato.set(row.contact_id, doContato);
    }
    // Primeira vista vence: a consulta já veio ordenada por atividade.
    if (porContato.has(row.contact_id)) continue;
    porContato.set(row.contact_id, {
      id: row.id,
      preview: row.last_message_preview,
      last_message_at: row.last_message_at,
      unread: row.unread_count_for_assignee ?? 0,
      // #5469: o card do funil pinta o rótulo do canal pela cor do número; o id
      // é o que liga o card à lista de canais (mesma cor da Inbox).
      channel_session_id: row.channel_session_id ?? null,
    });
  }

  return {
    leads: leads.map((lead) => {
      if (!lead.contact_id) return lead;
      const conversa = porContato.get(lead.contact_id);
      const marcadores = marcadoresPorContato.get(lead.contact_id);
      return {
        ...lead,
        // `null`, nunca ausente: contato sem conversa é "não há conversa", e é
        // assim que o card e o dossiê sabem mostrar "Abrir conversa" (#1993).
        // Ausente (`undefined`) fica para o lead SEM contato, que sai acima.
        conversa: conversa ?? null,
        // Vazio não vira campo, como `contact_tags`: o payload não engorda.
        ...(marcadores && marcadores.size > 0 ? { conversation_tags: [...marcadores] } : {}),
      };
    }),
    error: null,
    truncado,
  };
}

/**
 * Anexa os marcadores do CONTATO — a outra caixa de marcador do produto.
 *
 * O filtro de marcador do quadro lia só `crm_leads.tags`, escrita em "Editar
 * lead". Quem marca a PESSOA (no Inbox ou na ficha) escreve em `contacts.tags`,
 * e esse marcador não chegava ao quadro: não filtrava e nem aparecia na lista
 * de opções. É o mesmo desencontro que o Inbox tinha no filtro dele.
 *
 * LEFT, como o score e a conversa: negócio sem contato é estado normal, e o
 * card dele não pode sumir do quadro por não ter marcador de pessoa.
 *
 * Marcador vazio não vira campo: `contact_tags` só é escrito quando há alguma
 * etiqueta, para o payload do quadro não engordar com array vazio em todo card.
 *
 * A MESMA leitura de `contacts` também alimenta telefone, e-mail e links do card
 * (`anexarDadosDoContato`): uma consulta por quadro, não duas.
 */
async function withMarcadoresDoContato(
  supabase: SupabaseClient,
  organizationId: string,
  leadsDoQuadro: Lead[],
  /** Só módulo sem `contatos`: lê também o nome, para o filtro de texto livre (a resposta continua sem ele). */
  lerNome = false,
): Promise<{ leads: Lead[]; error: string | null }> {
  const contactIds = [
    ...new Set(leadsDoQuadro.map((l) => l.contact_id).filter((c): c is string => !!c)),
  ];
  if (contactIds.length === 0) return { leads: leadsDoQuadro, error: null };

  const { data, error } = await buscaEmLotes(contactIds, (lote) =>
    supabase
      .from("contacts")
      .select(
        "id, tags, phone_number, email, custom_fields, is_anonymized, avatar_storage_path, name, display_name",
      )
      .eq("organization_id", organizationId)
      .in("id", lote),
  );
  if (error) return { leads: leadsDoQuadro, error: error.message };

  const linhas = (data ?? []) as Array<{ id: string; tags: string[] | null } & LinhaDoContatoNoQuadro>;
  let leads = anexarDadosDoContato(leadsDoQuadro, linhas);

  // Só módulo sem `contatos`: uma leitura À PARTE do nome, que serve ao filtro de texto livre e é
  // anulada na resposta. A consulta de cima fica igual para sessão e módulo com `contatos`.
  if (lerNome) {
    const nomes = await buscaEmLotes(contactIds, (lote) =>
      supabase
        .from("contacts")
        .select("id, name, display_name, is_anonymized")
        .eq("organization_id", organizationId)
        .in("id", lote),
    );
    if (nomes.error) return { leads: leadsDoQuadro, error: nomes.error.message };
    leads = anexarNomeDoContato(leads, (nomes.data ?? []) as NomeDoContatoNoQuadro[]);
  }

  const porContato = new Map<string, string[]>();
  for (const row of linhas) {
    const tags = row.tags ?? [];
    if (tags.length > 0) porContato.set(row.id, tags);
  }
  if (porContato.size === 0) return { leads, error: null };

  return {
    leads: leads.map((lead) => {
      const contact_tags = lead.contact_id ? porContato.get(lead.contact_id) : undefined;
      return contact_tags ? { ...lead, contact_tags } : lead;
    }),
    error: null,
  };
}

async function withNextActions(
  supabase: SupabaseClient,
  organizationId: string,
  leads: Lead[],
  defaultPipelineId: string | null,
  abreAvisos: boolean,
): Promise<{ leads: Lead[]; error: string | null }> {
  const contactIds = [
    ...new Set(leads.map((l) => l.contact_id).filter((c): c is string => !!c)),
  ];
  if (contactIds.length === 0) return { leads, error: null };

  const { data: estados, error: estadosErr } = await buscaEmLotes(contactIds, (lote) =>
    supabase
      .from("lead_state")
      .select("contact_id, next_action, next_action_seq, updated_at")
      .eq("organization_id", organizationId)
      .in("contact_id", lote)
      .not("next_action", "is", null),
  );
  if (estadosErr) return { leads, error: estadosErr.message };
  if (estados.length === 0) return { leads, error: null };

  // Os candidatos SÓ de quem tem proposta (#4321): o roteador só olha os
  // negócios do contato que está em `estados`. Pedi-los para o quadro inteiro
  // custava uma consulta de `crm_leads` a cada 100 contatos em toda carga, para
  // quase sempre descartar tudo.
  const { data: candidatos, error: candErr } = await buscaEmLotes(
    [...new Set((estados as EstadoDoContato[]).map((e) => e.contact_id))],
    (lote) =>
      supabase
        .from("crm_leads")
        .select(
          "id, organization_id, pipeline_id, status, last_activity_at, created_at, contact_id",
        )
        .eq("organization_id", organizationId)
        .eq("status", "open")
        .in("contact_id", lote),
  );
  if (candErr) return { leads, error: candErr.message };

  const { porLead, ambiguas } = roteiaProximasAcoes(
    estados as EstadoDoContato[],
    (candidatos ?? []) as Array<LeadCandidate & { contact_id: string | null }>,
    { defaultPipelineId },
  );

  // Recusar o palpite não pode virar silêncio: a proposta que não achou dono vai
  // para a caixa, onde um humano desambigua. Escrever a partir de um GET não é
  // bonito, e é deliberado — a ambiguidade só EXISTE quando se olha o conjunto
  // de negócios abertos AGORA, e é aqui que esse olhar acontece. Fazer no
  // momento da escrita da proposta perderia o caso em que o segundo negócio
  // nasce depois dela.
  //
  // Só na SESSÃO (`abreAvisos`). Leitura com token de integração não abre aviso:
  // o GET do token tem escopo `config:read` e não pode gravar em
  // `agent_inbox_items` como efeito colateral (nem sai em `api_audit_log`). A
  // resposta continua trazendo o `next_action` calculado; o aviso aparece quando
  // alguém abre o quadro pela sessão. O acompanhamento administrativo de somente
  // leitura também só lê.
  if (abreAvisos) await avisaAmbiguas(organizationId, ambiguas);

  if (porLead.size === 0) return { leads, error: null };

  return {
    leads: leads.map((lead) => {
      const acao = porLead.get(lead.id);
      return acao ? { ...lead, next_action: acao } : lead;
    }),
    error: null,
  };
}

/**
 * Anexa o resumo das tarefas EM ABERTO de cada negócio — o selo do card.
 *
 * Uma leitura de `crm_tasks` para o quadro inteiro, em lotes de ids como as
 * outras: o card não pode custar uma consulta por negócio. Só as abertas vêm do
 * banco, porque é só o que o selo conta; a régua de "aberta" e "atrasada" é a
 * mesma da lista do dossiê (`lib/kanban/tarefas-no-quadro.ts`).
 *
 * Erro de leitura derruba o quadro com 500, como as outras etapas desta rota:
 * um quadro que some com o selo em silêncio diria "nenhuma tarefa pendente"
 * justamente no dia em que não sabe.
 */
async function withTarefas(
  supabase: SupabaseClient,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null; truncado: boolean }> {
  const leadIds = leads.map((l) => l.id);
  if (leadIds.length === 0) return { leads, error: null, truncado: false };

  // PAGINADO (#4321): `buscaEmLotes` sozinho quebra o `.in()` em lotes de 100
  // ids, mas cada lote era UMA consulta sem `.range()` — e o PostgREST corta
  // aquela consulta em 1.000 linhas caladas. Para `crm_tasks` isso não é
  // teórico: 100 negócios com uma dúzia de tarefas abertas cada já passam de
  // mil, e os cards do fim do lote perdiam o selo sem aviso nenhum. A ordem
  // `id` é o desempate que faz a página seguinte ser determinística.
  const { linhas, truncado, erro } = await lerPaginadoEmLotes<LinhaDaTarefaNoQuadro>(
    leadIds,
    (lote, inicio, fim, contar) =>
      supabase
        .from("crm_tasks")
        .select("lead_id, due_date, status", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .in("lead_id", lote)
        .in("status", ["pending", "in_progress"])
        .order("id")
        .range(inicio, fim),
  );
  if (erro) return { leads, error: erro, truncado: false };

  return {
    leads: anexarTarefasAosNegocios(leads, linhas),
    error: null,
    truncado,
  };
}

/**
 * Anexa a cada negócio do quadro o que os campos `file` do funil têm (#2829).
 *
 * Uma leitura de `crm_lead_attachments` para o quadro inteiro, em lotes de ids
 * como as outras etapas: o card não pode custar uma consulta por negócio.
 *
 * Funil SEM campo `file` sai daqui sem consultar nada — o `file` é a única forma
 * de haver anexo de campo personalizado, e quem nunca criou um não paga nem a
 * ida ao banco nem um byte na resposta.
 *
 * Erro de leitura derruba o quadro com 500, como as outras etapas: um quadro que
 * escondesse o anexo em silêncio diria "nenhum documento" justamente no dia em
 * que não sabe — e é a trava de etapa seguinte (fatia 2 da #2829) que vai
 * depender desta contagem para deixar o negócio andar.
 */
async function withAnexos(
  supabase: SupabaseClient,
  organizationId: string,
  leads: Lead[],
  campos: ReturnType<typeof camposDeArquivoDoNegocio>,
): Promise<{ leads: Lead[]; error: string | null; truncado: boolean }> {
  if (leads.length === 0 || campos.length === 0) return { leads, error: null, truncado: false };

  const leadIds = leads.map((l) => l.id);
  const chaves = campos.map((campo) => campo.key);

  // Paginado pelo mesmo motivo das tarefas (#4321): os anexos de 100 negócios
  // também crescem com o filho e também eram cortados em 1.000 por lote. A
  // ordem é a que o card já esperava (`created_at`), com `id` como desempate
  // para a página seguinte não repetir nem pular linha.
  const { linhas, truncado, erro } = await lerPaginadoEmLotes<LinhaDoAnexoNoQuadro>(
    leadIds,
    (lote, inicio, fim, contar) =>
      supabase
        .from("crm_lead_attachments")
        .select("lead_id, field_key, id, file_name, mime_type, file_size, created_at", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .in("lead_id", lote)
        .in("field_key", chaves)
        .order("created_at", { ascending: true })
        .order("id")
        .range(inicio, fim),
  );
  if (erro) return { leads, error: erro, truncado: false };

  return {
    leads: anexarAnexosAosNegocios(leads, linhas, campos) as Lead[],
    error: null,
    truncado,
  };
}

/**
 * Anexa o NOME DA EMPRESA do contato — só com o módulo Empresas e pessoas ligado (`crm_b2b`).
 * Três leituras por QUADRO (quatro por token), em lote, nunca por card; nenhuma quando o módulo está desligado ou o quadro
 * não tem contato. Falha aqui NÃO derruba o quadro (é exibição, como o nome do dono): o card só fica sem a
 * empresa, e o motivo vai para o log sem dado pessoal. `organization_id` explícito em toda consulta: no
 * caminho do token o cliente é o admin.
 */
async function withEmpresaDoContato(
  supabase: SupabaseClient,
  organizationId: string,
  leads: Lead[],
  /** O cliente do token não traz a pessoa de contato pessoal, e o vínculo dela com a empresa não conta. */
  porToken: boolean,
): Promise<{ leads: Lead[] }> {
  const contactIds = [...new Set(leads.map((l) => l.contact_id).filter((c): c is string => !!c))];
  if (contactIds.length === 0) return { leads };
  if (!(await empresaNoCardLigada(organizationId))) return { leads };

  const contatos = await buscaEmLotes(contactIds, (lote) =>
    supabase
      .from("contacts")
      .select("id, person_id, company_id, is_anonymized")
      .eq("organization_id", organizationId)
      .in("id", lote),
  );
  if (contatos.error) {
    logger.warn("[quadro] empresa do contato não lida (contatos)", { organizationId, erro: contatos.error.message });
    return { leads };
  }
  const vivos = ((contatos.data ?? []) as ContatoComEmpresa[]).filter((c) => !c.is_anonymized);

  let pessoas = [...new Set(vivos.map((c) => c.person_id).filter((p): p is string => !!p))];
  if (porToken) {
    const visiveis = await buscaEmLotes(pessoas, (lote) =>
      supabase.from("people").select("id").eq("organization_id", organizationId).in("id", lote),
    );
    if (visiveis.error) {
      logger.warn("[quadro] empresa do contato não lida (pessoas)", { organizationId, erro: visiveis.error.message });
      return { leads };
    }
    pessoas = visiveis.data.map((p) => p.id as string);
  }
  // `truncado` é ignorado de propósito: só faltaria a empresa em algum card, nunca um card.
  const vinculos = await lerPaginadoEmLotes<VinculoDaPessoa>(pessoas, (lote, inicio, fim, contar) =>
    supabase
      .from("company_people")
      .select("person_id, company_id, is_primary, created_at, id", contar ? { count: "exact" } : undefined)
      .eq("organization_id", organizationId)
      .in("person_id", lote)
      .order("created_at", { ascending: true })
      .order("id")
      .range(inicio, fim),
  );
  if (vinculos.erro) {
    logger.warn("[quadro] empresa do contato não lida (vínculos)", { organizationId, erro: vinculos.erro });
    return { leads };
  }

  const empresaIds = [
    ...new Set(
      [...vivos.map((c) => c.company_id), ...vinculos.linhas.map((v) => v.company_id)].filter(
        (e): e is string => !!e,
      ),
    ),
  ];
  const empresas = await buscaEmLotes(empresaIds, (lote) =>
    supabase
      .from("companies")
      .select("id, trade_name, legal_name")
      .eq("organization_id", organizationId)
      .in("id", lote),
  );
  if (empresas.error) {
    logger.warn("[quadro] empresa do contato não lida (empresas)", { organizationId, erro: empresas.error.message });
    return { leads };
  }

  return {
    leads: anexarEmpresaDoContato(leads, vivos, vinculos.linhas, (empresas.data ?? []) as EmpresaDoQuadro[]),
  };
}

/**
 * As colunas do negócio que o quadro REALMENTE entrega (#4321).
 *
 * O `select("*")` antigo puxava a linha inteira de `crm_leads` — colunas que
 * nenhum card lê viajavam em cada página de cada leitura. Esta lista é a do
 * contrato `Lead` (`lib/types/leads.ts`): o que sai daqui é o que a tela
 * consome, e o que não está aqui não sai. Coluna nova no contrato do quadro
 * entra AQUI junto com o tipo — o teste de forma (`route-paginacao.test.ts`)
 * cobra as duas coisas na mesma régua.
 *
 * `organization_id` e `position_in_stage`/`id` não são decoração: são as três
 * primeiras colunas de `idx_crm_leads_org_pipeline_position_id`
 * (`supabase/baseline.sql`), o índice que só é usado quando o filtro por
 * organização vai junto — e são elas que dão a ordem estável da paginação.
 */
const COLUNAS_DO_QUADRO = [
  "id",
  "organization_id",
  "pipeline_id",
  "stage_id",
  "contact_id",
  "title",
  "description",
  "status",
  "lost_reason",
  // #4191: a ficha do negócio desenha a classificação comercial a partir do
  // card que o quadro já entregou — sem estas três, a ficha pediria uma
  // segunda consulta só para saber se o negócio está classificado.
  "nao_comercial_em",
  "nao_comercial_motivo",
  "nao_comercial_por",
  "position_in_stage",
  "value_cents",
  "recurring_value_cents",
  "recurring_period",
  "recurring_months",
  // #6420: «Editar negócio» e a ficha abrem com o card que o quadro entregou. Sem
  // estas, o negócio faturado a uma empresa reabre como «O próprio contato».
  ...CAMPOS_DE_FATURACAO,
  "currency",
  "owner_user_id",
  "owner_kind",
  "owner_agent_id",
  "assigned_at",
  "last_activity_at",
  "stage_changed_at",
  "expected_close_date",
  "closed_at",
  "source",
  "source_metadata",
  "external_id",
  "custom_fields",
  "tags",
  "created_at",
  "updated_at",
  "created_by_user_id",
].join(", ");

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id: pipelineId } = await ctx.params;

  // Token de integração (receita B): `config:read` e papel admin, com o teto do
  // token. Sem `Authorization`, o ramo de sessão abaixo segue como era.
  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "pipeline_board",
      role: "viewer",
      scope: "config:read",
      tokenRole: "admin",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "pipelines.board", requestId);
    if (teto) return teto;
    return responder(
      authz.supabase,
      authz.organizationId,
      pipelineId,
      req,
      requestId,
      authz.idioma ?? IDIOMA_PADRAO,
      false,
      authz,
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) {
    return fail("unauthenticated", "Auth required.", 401, { requestId });
  }
  const authUser = await loadAuthUser();
  return responder(
    supabase,
    null,
    pipelineId,
    req,
    requestId,
    authUser?.idioma ?? "pt-BR",
    supportWriteError(authUser?.support) === null,
  );
}

/**
 * O resultado da leitura dos negócios — as duas formas, num tipo só.
 *
 * O caminho de hoje (`lerPaginado`) lê TUDO e prova o fim; a janela
 * (`lerJanela`) lê um pedaço e diz se há mais. `temMais`/`cursor` só existem na
 * janela — a resposta sem `?limite=` não ganha `meta` nenhum.
 */
interface LeituraDoQuadro {
  linhas: Lead[];
  truncado: boolean;
  erro: string | null;
  temMais?: boolean;
  cursor?: string | null;
}

/**
 * O corpo do quadro, com o cliente e o filtro de organização já decididos pelo
 * portão. `orgDoToken` é `null` na sessão: a organização sai do próprio funil,
 * como sempre saiu. No token ela vem da linha do token e entra em cada consulta
 * à mão, porque o cliente é o admin (service role, sem RLS).
 */
async function responder(
  supabase: SupabaseClient,
  orgDoToken: string | null,
  pipelineId: string,
  req: NextRequest,
  requestId: string,
  idioma: Idioma,
  /** Aviso de ambiguidade é escrita: só a sessão que pode escrever o abre (ver `withNextActions`). */
  abreAvisos: boolean,
  /** Só no caminho do token: módulo sem a área `contatos` não recebe dado de contato (Spec 33, F3). */
  quemChama?: { actor: { type: string }; contatoVisivel?: boolean },
): Promise<Response> {
  const t = (texto: string) => traduzir(texto, idioma);

  // ─── A JANELA (#4321, passo 2) ──────────────────────────────────────────
  // `?limite=` LIGA a leitura por pedaço; `?cursor=` pede a seguinte. Sem
  // `limite` nada disto existe e a rota responde o de sempre — a tela não sabe
  // destes parâmetros, e não precisa saber para continuar funcionando.
  //
  // A validação vem ANTES de qualquer consulta: limite fora da faixa ou cursor
  // malformado não podem virar "leu o funil inteiro e devolveu a página 1",
  // que é o desfecho silencioso de ignorar o parâmetro.
  //
  // ⚠️ Com janela, o `?lead=` do dossiê só é mantido pelo recorte de encerrados
  // se o negócio cair NO PEDAÇO lido. Quem pagina não deve contar com ele — o
  // dossiê tem porta própria (`GET /api/v1/leads/[id]`) e a tela de hoje não
  // manda `limite`, então o comportamento dela não mudou.
  const paramsDaJanela = janelaDoQuadroSchema.safeParse({
    limite: req.nextUrl.searchParams.get("limite") ?? undefined,
    cursor: req.nextUrl.searchParams.get("cursor") ?? undefined,
  });
  if (!paramsDaJanela.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      requestId,
      details: paramsDaJanela.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const limite = paramsDaJanela.data.limite;
  let filtroDoCursor: string | null = null;
  if (paramsDaJanela.data.cursor) {
    // Cursor SEM limite não abre janela: ele seria ignorado e a resposta
    // voltaria com o funil inteiro depois de o cliente pedir "a próxima
    // página" — a tela mostraria a página 1 de novo, sem erro nenhum.
    if (limite === undefined) {
      return fail("validation_failed", t("Query inválida."), 422, {
        requestId,
        details: { cursor: ["cursor exige `limite`"] },
      });
    }
    const cursor = lerCursorDoQuadro(paramsDaJanela.data.cursor);
    if (!cursor) return fail("invalid_cursor", t("Cursor inválido."), 400, { requestId });
    filtroDoCursor = filtroDepoisDoCursor(cursor);
  }

  let consultaDoFunil = supabase.from("crm_pipelines").select("*").eq("id", pipelineId);
  if (orgDoToken) consultaDoFunil = consultaDoFunil.eq("organization_id", orgDoToken);
  const { data: pipeline, error: pipelineErr } = await consultaDoFunil.maybeSingle();
  if (pipelineErr) return fail("internal_error", pipelineErr.message, 500, { requestId });
  if (!pipeline) return fail("resource_not_found", t("Pipeline não encontrado."), 404, { requestId });

  // Etapas e negócios filtram pela organização do funil nos dois ramos: a RLS
  // só vale na sessão, e o token usa o cliente admin.
  const orgId = (pipeline as Pipeline).organization_id;

  // A consulta dos negócios SEM o recorte: quem decide entre "ler tudo, provando
  // o fim" (hoje) e "um pedaço com cursor" (janela) é o chamador. O cursor entra
  // antes do `range` porque ele é FILTRO: sem ele, a página seguinte releria do
  // começo e repetiria cards.
  const consultaDosNegocios = (inicio: number, fim: number, contar: boolean) => {
    let consulta = supabase
      .from("crm_leads")
      // O genérico explícito (`<string, Lead>`) porque a lista de colunas é
      // montada em tempo de execução: sem ele o tipo da linha vira
      // `GenericStringError[]` e o `lerPaginado<Lead>` não fecha.
      .select<string, Lead>(COLUNAS_DO_QUADRO, contar ? { count: "exact" } : undefined)
      // O `organization_id` não é redundância com a RLS: é a PRIMEIRA coluna de
      // `idx_crm_leads_org_pipeline_position_id` (`supabase/baseline.sql`). Sem
      // ele o índice não serve e a consulta varre o funil inteiro filtrando a
      // organização linha a linha.
      .eq("organization_id", orgId)
      .eq("pipeline_id", pipelineId)
      .neq("status", "archived")
      // Pessoal não entra no quadro (spec 21, etapa 8) via campo calculado
      // (migration 9765); o coalesce preserva negócio sem contato. No banco,
      // para o count/cursor paginado descreverem o conjunto visível.
      .eq("contato_pessoal", false)
      .order("position_in_stage")
      .order("id");
    if (filtroDoCursor) consulta = consulta.or(filtroDoCursor);
    return consulta.range(inicio, fim);
  };

  const promessaDosLeads: Promise<LeituraDoQuadro> =
    limite === undefined
      ? lerPaginado<Lead>(consultaDosNegocios)
      : lerJanela<Lead>(consultaDosNegocios, limite);

  const [{ data: stages, error: stagesErr }, leituraDosLeads] = await Promise.all([
    supabase
      .from("crm_stages")
      .select("*")
      .eq("organization_id", orgId)
      .eq("pipeline_id", pipelineId)
      .eq("is_archived", false)
      .order("position"),
    // ─── A LEITURA (#4321) ────────────────────────────────────────────────
    // O PostgREST corta TODA resposta em `max_rows` (1000, `supabase/config.toml`)
    // sem erro: sem `.range()` o quadro de um funil grande chegava com um pedaço
    // arbitrário e a tela dizia que era o funil inteiro.
    //
    // No caminho de HOJE (`lerPaginado`) o quadro lê o funil inteiro e prova o
    // fim pelo `count` exato da primeira página — quando não consegue provar
    // (mais páginas que o teto), devolve `truncado` e a resposta AVISA.
    //
    // Com `?limite=`, `lerJanela` lê `limite + 1` linhas e para: o funil não é
    // percorrido, e o "tem mais" sai da linha extra.
    promessaDosLeads,
  ]);

  if (stagesErr) return fail("internal_error", stagesErr.message, 500, { requestId });
  if (leituraDosLeads.erro) {
    return fail("internal_error", leituraDosLeads.erro, 500, { requestId });
  }
  const leads = leituraDosLeads.linhas;

  // Contato pessoal já foi excluído no BANCO pela query do quadro
  // (`contato_pessoal = false`, migration 9765), sem lista de ids/limite; a
  // linha continua no banco (spec 21, etapa 8 — critério 4) e volta ao
  // desmarcar. NUNCA `delete`.
  const leadsVisiveis = (leads ?? []) as Lead[];

  // ─── O RECORTE DE ENCERRADOS ANTIGOS (#2995) ────────────────────────────
  // A opção é POR FUNIL (`crm_pipelines.settings.ocultar_encerrados_dias`,
  // lida do pipeline que a consulta acima já trouxe) e vem desligada: chave
  // ausente devolve `null` e o quadro segue trazendo tudo, como sempre trouxe.
  //
  // Mesmo lugar e mesma técnica do filtro de contato pessoal acima — em MEMÓRIA,
  // sobre a lista já lida —, e pelo mesmo motivo: o quadro não pagina (ordena
  // tudo por `position_in_stage` numa leitura só), então filtrar depois de ler
  // não perde nada e evita uma segunda ida ao banco só para saber a opção antes
  // de buscar. É pergunta de EXIBIÇÃO: a linha continua no banco com o
  // histórico intacto, e desligar a opção a traz de volta inteira. Nada aqui
  // apaga, arquiva ou mexe em `status`.
  //
  // O `?lead=` é o negócio que o link pediu (o dossiê abre por ele): fica mesmo
  // antigo. Ele só é comparado com a lista JÁ filtrada acima, então não traz de
  // volta nada que o filtro de contato pessoal tirou.
  const leadsDoQuadro = recortaEncerradosAntigos(
    leadsVisiveis,
    diasDeRecorte((pipeline as Pipeline).settings),
    new Date(),
    req.nextUrl.searchParams.get("lead"),
  );

  const leadsWithOwner = await withOwnerAgents(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsDoQuadro,
  );
  if (leadsWithOwner.error) {
    return fail("internal_error", leadsWithOwner.error, 500, { requestId });
  }

  // O NOME do responsável humano (#3945, fatia 2): leituras fixas por quadro,
  // nunca uma por card — ver `lib/kanban/nome-do-dono.ts`. Falha aqui NÃO
  // derruba o quadro: o card cai no rótulo anterior.
  const leadsComNomeDoDono = await withOwnerUserNames(
    (pipeline as Pipeline).organization_id,
    leadsWithOwner.leads,
  );

  const { data: pipelinePadrao } = await supabase
    .from("crm_pipelines")
    .select("id")
    .eq("organization_id", (pipeline as Pipeline).organization_id)
    .eq("is_default", true)
    .maybeSingle();

  const leadsComAcao = await withNextActions(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComNomeDoDono,
    (pipelinePadrao as { id: string } | null)?.id ?? null,
    abreAvisos,
  );
  if (leadsComAcao.error) {
    return fail("internal_error", leadsComAcao.error, 500, { requestId });
  }

  const leadsComScore = await withScores(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComAcao.leads,
  );
  if (leadsComScore.error) {
    return fail("internal_error", leadsComScore.error, 500, { requestId });
  }

  // As tarefas entram NO MEIO da cadeia, e não no fim: a resposta continua
  // saindo de `withMarcadoresDoContato`, a última etapa que as cercas do quadro
  // vigiam (`kanban-atalho-conversa`, `funil-mostra-dados-do-cliente`,
  // `funil-filtro-de-tag-le-as-duas-caixas`). A ordem não muda o resultado: cada
  // etapa só acrescenta o próprio campo ao lead.
  //
  // A EMPRESA do contato (módulo B2B) entra aqui também, antes das tarefas, pelo mesmo motivo: cada etapa
  // só acrescenta o próprio campo ao lead.
  const leadsComEmpresa = await withEmpresaDoContato(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComScore.leads,
    orgDoToken !== null,
  );
  const leadsComTarefas = await withTarefas(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComEmpresa.leads,
  );
  if (leadsComTarefas.error) {
    return fail("internal_error", leadsComTarefas.error, 500, { requestId });
  }

  // Os anexos dos campos `file` (#2829) entram ANTES da conversa e dos
  // marcadores, que seguem sendo a última etapa vigiada pelas cercas do quadro
  // (`kanban-atalho-conversa`, `funil-mostra-dados-do-cliente`). Cada etapa só
  // acrescenta o próprio campo ao lead, então a ordem não muda o resultado.
  const leadsComAnexos = await withAnexos(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComTarefas.leads,
    camposDeArquivoDoNegocio((pipeline as Pipeline).settings),
  );
  if (leadsComAnexos.error) {
    return fail("internal_error", leadsComAnexos.error, 500, { requestId });
  }

  const leadsComConversa = await withConversas(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComAnexos.leads,
  );
  if (leadsComConversa.error) {
    return fail("internal_error", leadsComConversa.error, 500, { requestId });
  }

  const truncado =
    leituraDosLeads.truncado ||
    leadsComTarefas.truncado ||
    leadsComAnexos.truncado ||
    leadsComConversa.truncado;

  const leadsComMarcadores = await withMarcadoresDoContato(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComConversa.leads,
    quemChama ? moduloSemContato(quemChama) : false,
  );
  if (leadsComMarcadores.error) {
    return fail("internal_error", leadsComMarcadores.error, 500, { requestId });
  }

  const board: BoardData = {
    pipeline: pipeline as Pipeline,
    stages: (stages ?? []) as Stage[],
    leads: leadsComMarcadores.leads.map(
      (lead) =>
        ocultarProvaMetaNaResposta(lead as unknown as Record<string, unknown>) as unknown as Lead,
    ),
    // O AVISO anda com o corpo (#4321): quando a leitura não conseguiu provar o
    // fim, quem desenha o quadro precisa saber que está vendo um recorte — o
    // resto do contrato fica igual. Ausente quando o fim foi provado, então o
    // quadro pequeno responde byte a byte o que respondia antes.
    ...(truncado ? { truncado: true as const } : {}),
  };

  // A JANELA anda no ENVELOPE (`meta`), não no corpo: `data` continua com as
  // três chaves de sempre. Sem `?limite=`, `meta` nem existe — o corpo é o de
  // hoje, byte a byte, e é o que o caso (c) de `route-janela.test.ts` tranca.
  //
  // Nada de `total` aqui: o número honesto por etapa é `count(*)`/`sum()` no
  // banco (RPC `security invoker`), porque os recortes de EXIBIÇÃO — contato
  // pessoal e encerrados antigos — saem depois da leitura. Um `total` daqui
  // prometeria mais cards do que o quadro pode mostrar.
  const meta =
    limite === undefined
      ? undefined
      : {
          cursor: leituraDosLeads.cursor ?? null,
          has_more: leituraDosLeads.temMais === true,
          limite,
        };

  return ok(quemChama ? redigirContatoParaModulo(quemChama, board) : board, {
    requestId,
    ...(meta ? { meta } : {}),
    headers: truncado ? { "X-Quadro-Truncado": "1" } : undefined,
  });
}
