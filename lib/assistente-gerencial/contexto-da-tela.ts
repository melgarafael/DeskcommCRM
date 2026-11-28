import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { NAV_CATALOG } from "@/lib/navigation/catalogo";

import type { Database } from "@/lib/database.types";
import { COLUNAS_DO_TIPO_DE_AGENDAMENTO } from "@/lib/agenda/consulta";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const AGENTE = new RegExp(`^/app/ai/agents/(${UUID})$`, "i");
const FOLLOWUP = new RegExp(`^/app/ai/followups/(${UUID})$`, "i");
const AUTOMACAO = new RegExp(`^/app/webhooks/automacoes/(${UUID})$`, "i");
const STUDIO = new RegExp(`^/app/assistente/(${UUID})$`, "i");

export const contextoDaTelaRecebidoSchema = z.strictObject({
  conversa_id: z.uuid().optional(),
  caso_id: z.uuid().optional(),
  destinos: z.array(z.string().startsWith("/app/").max(200)).max(300).optional(),
  pathname: z
    .string()
    .trim()
    .min(4)
    .max(300)
    .regex(/^\/app(?:\/|$)/, "A tela precisa pertencer ao aplicativo."),
});

export type ContextoDaTelaRecebido = z.infer<typeof contextoDaTelaRecebidoSchema>;

export interface TelaSegura {
  id:
    | "agente"
    | "agentes"
    | "agenda"
    | "automacao"
    | "followup"
    | "inbox"
    | "analise"
    | "configuracoes"
    | "studio"
    | "aplicativo";
  nome: string;
  caminho: string;
  recurso_id?: string;
  pode_diagnosticar: boolean;
}

/**
 * Traduz uma rota não confiável para um vocabulário pequeno e conhecido.
 * IDs só sobrevivem quando pertencem a uma rota reconhecida; a posse do
 * recurso ainda é conferida no banco com `organization_id` da sessão.
 */
export function resolverTelaSegura(pathname: string): TelaSegura {
  const caminho = pathname.length > 4 ? pathname.replace(/\/+$/, "") : pathname;
  const agente = AGENTE.exec(caminho);
  if (agente?.[1]) {
    return {
      id: "agente",
      nome: "Configuração do agente",
      caminho: `/app/ai/agents/${agente[1]}`,
      recurso_id: agente[1],
      pode_diagnosticar: true,
    };
  }
  const followup = FOLLOWUP.exec(caminho);
  if (followup?.[1]) {
    return {
      id: "followup",
      nome: "Editor de follow-up",
      caminho: `/app/ai/followups/${followup[1]}`,
      recurso_id: followup[1],
      pode_diagnosticar: true,
    };
  }
  const automacao = AUTOMACAO.exec(caminho);
  if (automacao?.[1]) {
    return {
      id: "automacao",
      nome: "Editor de automação",
      caminho: `/app/webhooks/automacoes/${automacao[1]}`,
      recurso_id: automacao[1],
      pode_diagnosticar: true,
    };
  }
  const studio = STUDIO.exec(caminho);
  if (studio?.[1]) {
    return {
      id: "studio",
      nome: "Studio visual",
      caminho: `/app/assistente/${studio[1]}`,
      recurso_id: studio[1],
      pode_diagnosticar: true,
    };
  }
  if (caminho === "/app/ai/agents" || caminho === "/app/ai/agents/new") {
    return { id: "agentes", nome: "Agentes de IA", caminho, pode_diagnosticar: false };
  }
  if (caminho === "/app/agenda" || caminho === "/app/settings/tenant/agenda") {
    return { id: "agenda", nome: "Agenda", caminho, pode_diagnosticar: true };
  }
  if (/^\/app\/webhooks\/automacoes(?:\/|$)/.test(caminho)) {
    return { id: "automacao", nome: "Automações", caminho, pode_diagnosticar: false };
  }
  if (/^\/app\/ai\/followups(?:\/|$)/.test(caminho)) {
    return { id: "followup", nome: "Follow-ups", caminho, pode_diagnosticar: false };
  }
  if (/^\/app\/inbox(?:\/|$)/.test(caminho)) {
    return { id: "inbox", nome: "Caixa de entrada", caminho, pode_diagnosticar: false };
  }
  if (/^\/app\/anali(?:se|ses)(?:\/|$)/.test(caminho)) {
    return { id: "analise", nome: "Análises", caminho, pode_diagnosticar: false };
  }
  if (/^\/app\/settings(?:\/|$)/.test(caminho)) {
    return { id: "configuracoes", nome: "Configurações", caminho, pode_diagnosticar: false };
  }
  if (/^\/app\/assistente(?:\/|$)/.test(caminho)) {
    return { id: "studio", nome: "Studio visual", caminho, pode_diagnosticar: false };
  }
  if (caminho === "/app/connections") {
    return { id: "configuracoes", nome: "Conexões", caminho, pode_diagnosticar: true };
  }
  const destino = NAV_CATALOG.find(d => d.href === caminho);
  if (destino) return { id: "aplicativo", nome: destino.label, caminho: destino.href, pode_diagnosticar: false };
  return { id: "aplicativo", nome: "Aplicativo", caminho: "/app", pode_diagnosticar: false };
}

const FERRAMENTAS_DE_AGENDA = new Set([
  "crm_find_free_slots",
  "crm_list_appointments",
  "crm_book_appointment",
  "crm_find_and_book_appointment",
  "crm_reschedule_appointment",
  "crm_cancel_appointment",
]);

interface ExecucaoRecente {
  status: string;
  error_code: string | null;
  created_at: string;
}

type OrigemDaCredencial =
  "organizacao_selecionada" | "herda_credencial_da_instalacao" | "nao_verificada";

export interface DiagnosticoDoAgente {
  tipo: "agente";
  estado: "verificado" | "nao_encontrado" | "indisponivel";
  agente?: {
    id: string;
    nome: string;
    ativo: boolean;
    arquivado: boolean;
    pausado: boolean;
    modo_de_operacao: string | null;
    versao_publicada: boolean;
    ferramentas_de_agenda: string[];
    tipos_de_agendamento_ativos: number | null;
    canal: { configurado: boolean; status: string | null };
    credencial: OrigemDaCredencial;
    execucoes_recentes: ExecucaoRecente[];
  };
  problemas_encontrados: string[];
  verificacoes_indisponiveis: string[];
  links_seguros: Array<{ rotulo: string; href: string }>;
}

type ClienteDeLeitura = SupabaseClient<Database>;

interface DiagnosticoComum {
  estado: "verificado" | "nao_encontrado" | "indisponivel";
  problemas_encontrados: string[];
  verificacoes_indisponiveis: string[];
  links_seguros: Array<{ rotulo: string; href: string }>;
}

export type DiagnosticoDaTela =
  | DiagnosticoDoAgente
  | (DiagnosticoComum & {
      tipo: "followup";
      followup?: {
        id: string;
        nome: string;
        status: string;
        versao_publicada: boolean;
        inscricoes_em_andamento: number | null;
        execucoes_recentes_com_erro: number | null;
      };
    })
  | (DiagnosticoComum & {
      tipo: "automacao";
      automacao?: {
        id: string;
        nome: string;
        ativa: boolean;
        gatilho: string;
        total_execucoes: number;
        execucoes_recentes_com_erro: number | null;
      };
    })
  | (DiagnosticoComum & {
      tipo: "studio";
      studio?: { id: string; nome: string; atualizado_em: string; total_blocos: number | null };
    })
  | (DiagnosticoComum & {
      tipo: "canais";
      canais?: { total: number; funcionando: number; com_problema: number; arquivados: number };
    })
  | (DiagnosticoComum & {
      tipo: "agenda";
      agenda?: {
        tipos_ativos: number;
        tipos_inativos: number;
        tipos_ativos_sem_responsavel: number;
        lembretes_sem_canal: number;
      };
    });

function indisponivel(
  tipo: Exclude<DiagnosticoDaTela["tipo"], "agente">,
  verificacao: string,
  links: DiagnosticoComum["links_seguros"],
): DiagnosticoDaTela {
  return {
    tipo,
    estado: "indisponivel",
    problemas_encontrados: [],
    verificacoes_indisponiveis: [verificacao],
    links_seguros: links,
  } as DiagnosticoDaTela;
}

function quantidadeDeBlocos(graph: unknown): number | null {
  if (!graph || typeof graph !== "object" || Array.isArray(graph)) return null;
  const nodes = (graph as { nodes?: unknown }).nodes;
  return Array.isArray(nodes) ? nodes.length : null;
}

interface EspacoStudioLido {
  id: string;
  name: string;
  graph: unknown;
  updated_at: string;
}

interface ConsultaDoStudio {
  select(colunas: string): ConsultaDoStudio;
  eq(coluna: string, valor: string): ConsultaDoStudio;
  maybeSingle(): Promise<{ data: EspacoStudioLido | null; error: unknown }>;
}

interface ClienteDoStudio {
  from(tabela: "studio_spaces"): ConsultaDoStudio;
}

/**
 * Retrato somente de leitura para a tela de um agente. Toda consulta carrega o
 * filtro da organização da sessão, inclusive usando um cliente que já obedece
 * RLS. Falha parcial vira informação explícita; nunca vira dado inventado.
 */
export async function diagnosticarTelaDoAgente(
  db: ClienteDeLeitura,
  organizationId: string,
  tela: TelaSegura,
): Promise<DiagnosticoDoAgente | null> {
  if (tela.id !== "agente" || !tela.recurso_id) return null;

  const links = [
    { rotulo: "Abrir configuração do agente", href: tela.caminho },
    { rotulo: "Abrir configuração da agenda", href: "/app/settings/tenant/agenda" },
    { rotulo: "Abrir credenciais de IA", href: "/app/ai/credentials" },
  ];
  const { data: agente, error: erroAgente } = await db
    .from("ai_agents")
    .select("id, name, is_active, archived_at, paused_at, operation_mode, published_version_id")
    .eq("organization_id", organizationId)
    .eq("id", tela.recurso_id)
    .maybeSingle();

  if (erroAgente) {
    return {
      tipo: "agente",
      estado: "indisponivel",
      problemas_encontrados: [],
      verificacoes_indisponiveis: ["cadastro do agente"],
      links_seguros: links,
    };
  }
  if (!agente) {
    return {
      tipo: "agente",
      estado: "nao_encontrado",
      problemas_encontrados: ["O agente não existe nesta organização ou não está acessível."],
      verificacoes_indisponiveis: [],
      links_seguros: links,
    };
  }

  const problemas: string[] = [];
  const indisponiveis: string[] = [];
  if (!agente.is_active) problemas.push("O agente está desativado.");
  if (agente.archived_at) problemas.push("O agente está arquivado.");
  if (agente.paused_at) problemas.push("O agente está pausado.");
  if (!agente.published_version_id) problemas.push("O agente não possui uma versão publicada.");

  let ferramentasDeAgenda: string[] = [];
  let tiposAtivos: number | null = null;
  let canal: { configurado: boolean; status: string | null } = {
    configurado: false,
    status: null,
  };
  let credencial: OrigemDaCredencial = "nao_verificada";
  let execucoes: ExecucaoRecente[] = [];

  if (agente.published_version_id) {
    const { data: versao, error: erroVersao } = await db
      .from("ai_agent_versions")
      .select("id, tool_ids, operator_tool_ids, credential_id, channel_session_id, status")
      .eq("organization_id", organizationId)
      .eq("agent_id", agente.id)
      .eq("id", agente.published_version_id)
      .maybeSingle();

    if (erroVersao) {
      indisponiveis.push("versão publicada");
    } else if (!versao || versao.status !== "published") {
      problemas.push("O ponteiro de publicação não leva a uma versão publicada válida.");
    } else {
      ferramentasDeAgenda = [
        ...new Set([...(versao.tool_ids ?? []), ...(versao.operator_tool_ids ?? [])]),
      ].filter((id) => FERRAMENTAS_DE_AGENDA.has(id));
      if (ferramentasDeAgenda.length === 0) {
        problemas.push("A versão publicada não possui ferramenta de agenda.");
      } else {
        const tipos = await db
          .from("calendar_event_types")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", organizationId)
          .eq("is_active", true);
        if (tipos.error) indisponiveis.push("tipos de agendamento");
        else {
          tiposAtivos = tipos.count ?? 0;
          if (tiposAtivos === 0) problemas.push("Não existe tipo de agendamento ativo.");
        }
      }

      credencial = versao.credential_id
        ? "organizacao_selecionada"
        : "herda_credencial_da_instalacao";
      canal = { configurado: Boolean(versao.channel_session_id), status: null };
      if (!versao.channel_session_id) {
        indisponiveis.push(
          "canal próprio ausente; o agente pode depender de um roteador, que este diagnóstico ainda não verifica",
        );
      } else {
        const { data: sessao, error: erroSessao } = await db
          .from("channel_sessions")
          .select("status, archived_at")
          .eq("organization_id", organizationId)
          .eq("id", versao.channel_session_id)
          .maybeSingle();
        if (erroSessao) indisponiveis.push("estado do canal");
        else if (!sessao) problemas.push("O canal selecionado não existe nesta organização.");
        else {
          canal = { configurado: true, status: sessao.status };
          if (sessao.archived_at) problemas.push("O canal selecionado está arquivado.");
          if (sessao.status.toUpperCase() !== "WORKING") {
            problemas.push(`O canal selecionado está com estado ${sessao.status}.`);
          }
        }
      }
    }
  }

  const ultimas = await db
    .from("ai_agent_runs")
    .select("status, error_code, created_at")
    .eq("organization_id", organizationId)
    .eq("agent_id", agente.id)
    .order("created_at", { ascending: false })
    .limit(5);
  if (ultimas.error) indisponiveis.push("execuções recentes");
  else {
    execucoes = (ultimas.data ?? []).map((item) => ({
      status: item.status,
      error_code: item.error_code,
      created_at: item.created_at,
    }));
    const falhas = execucoes.filter((item) => item.status === "failed" || item.error_code);
    if (falhas.length > 0) {
      problemas.push(
        falhas.length === 1 && execucoes.length === 1
          ? "A execução mais recente registrou falha ou código de erro."
          : `${falhas.length} das ${execucoes.length} execuções recentes registraram falha ou código de erro.`,
      );
    }
  }

  return {
    tipo: "agente",
    estado: "verificado",
    agente: {
      id: agente.id,
      nome: agente.name,
      ativo: agente.is_active,
      arquivado: Boolean(agente.archived_at),
      pausado: Boolean(agente.paused_at),
      modo_de_operacao: agente.operation_mode,
      versao_publicada: Boolean(agente.published_version_id),
      ferramentas_de_agenda: ferramentasDeAgenda,
      tipos_de_agendamento_ativos: tiposAtivos,
      canal,
      credencial,
      execucoes_recentes: execucoes,
    },
    problemas_encontrados: problemas,
    verificacoes_indisponiveis: indisponiveis,
    links_seguros: links,
  };
}

async function diagnosticarFollowup(
  db: ClienteDeLeitura,
  organizationId: string,
  tela: TelaSegura,
): Promise<DiagnosticoDaTela> {
  const links = [
    { rotulo: "Abrir este follow-up", href: tela.caminho },
    { rotulo: "Ver todos os follow-ups", href: "/app/ai/followups" },
  ];
  const { data: fluxo, error } = await db
    .from("followup_flow_pointers")
    .select("id,name,status,active_version_id")
    .eq("organization_id", organizationId)
    .eq("id", tela.recurso_id!)
    .maybeSingle();
  if (error) return indisponivel("followup", "cadastro do follow-up", links);
  if (!fluxo) {
    return {
      tipo: "followup",
      estado: "nao_encontrado",
      problemas_encontrados: [
        "O follow-up não existe nesta organização ou não está acessível.",
      ],
      verificacoes_indisponiveis: [],
      links_seguros: links,
    };
  }
  const problemas: string[] = [];
  const indisponiveis: string[] = [];
  if (fluxo.status !== "active") problemas.push(`O follow-up está com estado ${fluxo.status}.`);
  if (!fluxo.active_version_id) problemas.push("O follow-up não possui uma versão publicada.");

  const inscricoes = await db
    .from("followup_enrollments")
    .select("status,last_error", { count: "exact" })
    .eq("organization_id", organizationId)
    .eq("pointer_id", fluxo.id)
    .in("status", ["active", "waiting_reply", "pending"])
    .limit(20);
  let emAndamento: number | null = null;
  let comErro: number | null = null;
  if (inscricoes.error) indisponiveis.push("inscrições em andamento");
  else {
    emAndamento = inscricoes.count ?? inscricoes.data?.length ?? 0;
    comErro = (inscricoes.data ?? []).filter((item) => Boolean(item.last_error)).length;
    if (comErro > 0) {
      problemas.push(
        `${comErro} das inscrições recentes consultadas registraram erro sem expor seu conteúdo.`,
      );
    }
  }
  return {
    tipo: "followup",
    estado: "verificado",
    followup: {
      id: fluxo.id,
      nome: fluxo.name,
      status: fluxo.status,
      versao_publicada: Boolean(fluxo.active_version_id),
      inscricoes_em_andamento: emAndamento,
      execucoes_recentes_com_erro: comErro,
    },
    problemas_encontrados: problemas,
    verificacoes_indisponiveis: indisponiveis,
    links_seguros: links,
  };
}

async function diagnosticarAutomacao(
  db: ClienteDeLeitura,
  organizationId: string,
  tela: TelaSegura,
): Promise<DiagnosticoDaTela> {
  const links = [
    { rotulo: "Abrir esta automação", href: tela.caminho },
    { rotulo: "Ver todas as automações", href: "/app/settings/automacoes" },
  ];
  const { data: regra, error } = await db
    .from("automation_rules")
    .select("id,name,is_active,trigger_event,run_count")
    .eq("organization_id", organizationId)
    .eq("id", tela.recurso_id!)
    .maybeSingle();
  if (error) return indisponivel("automacao", "cadastro da automação", links);
  if (!regra) {
    return {
      tipo: "automacao",
      estado: "nao_encontrado",
      problemas_encontrados: [
        "A automação não existe nesta organização ou não está acessível.",
      ],
      verificacoes_indisponiveis: [],
      links_seguros: links,
    };
  }
  const problemas: string[] = [];
  const indisponiveis: string[] = [];
  if (!regra.is_active) problemas.push("A automação está desativada.");
  const execucoes = await db
    .from("automation_rule_runs")
    .select("status")
    .eq("organization_id", organizationId)
    .eq("rule_id", regra.id)
    .order("created_at", { ascending: false })
    .limit(10);
  let comErro: number | null = null;
  if (execucoes.error) indisponiveis.push("execuções recentes da automação");
  else {
    comErro = (execucoes.data ?? []).filter((item) =>
      ["failed", "partial"].includes(item.status),
    ).length;
    if (comErro > 0) {
      problemas.push(`${comErro} das execuções recentes falharam ou terminaram parcialmente.`);
    }
  }
  return {
    tipo: "automacao",
    estado: "verificado",
    automacao: {
      id: regra.id,
      nome: regra.name,
      ativa: regra.is_active,
      gatilho: regra.trigger_event,
      total_execucoes: regra.run_count,
      execucoes_recentes_com_erro: comErro,
    },
    problemas_encontrados: problemas,
    verificacoes_indisponiveis: indisponiveis,
    links_seguros: links,
  };
}

async function diagnosticarStudio(
  db: ClienteDeLeitura,
  organizationId: string,
  tela: TelaSegura,
): Promise<DiagnosticoDaTela> {
  const links = [
    { rotulo: "Abrir este espaço", href: tela.caminho },
    { rotulo: "Ver espaços do Studio", href: "/app/assistente" },
  ];
  // `studio_spaces` pertence ao módulo opcional e, por isso, não aparece no
  // tipo gerado do núcleo. O contrato mínimo abaixo mantém esta leitura tipada
  // sem editar `database.types.ts`, que é arquivo gerado.
  const studioDb = db as unknown as ClienteDoStudio;
  const { data: espaco, error } = await studioDb
    .from("studio_spaces")
    .select("id,name,graph,updated_at")
    .eq("organization_id", organizationId)
    .eq("id", tela.recurso_id!)
    .maybeSingle();
  if (error) return indisponivel("studio", "espaço do Studio", links);
  if (!espaco) {
    return {
      tipo: "studio",
      estado: "nao_encontrado",
      problemas_encontrados: [
        "O espaço não existe nesta organização ou o módulo Studio não está disponível.",
      ],
      verificacoes_indisponiveis: [],
      links_seguros: links,
    };
  }
  const totalBlocos = quantidadeDeBlocos(espaco.graph);
  return {
    tipo: "studio",
    estado: "verificado",
    studio: {
      id: espaco.id,
      nome: espaco.name,
      atualizado_em: espaco.updated_at,
      total_blocos: totalBlocos,
    },
    problemas_encontrados:
      totalBlocos === 0 ? ["O espaço está vazio; ainda não há blocos para organizar."] : [],
    verificacoes_indisponiveis:
      totalBlocos === null ? ["quantidade de blocos do espaço"] : [],
    links_seguros: links,
  };
}

async function diagnosticarCanais(
  db: ClienteDeLeitura,
  organizationId: string,
): Promise<DiagnosticoDaTela> {
  const links = [{ rotulo: "Abrir conexões", href: "/app/connections" }];
  const { data, error } = await db
    .from("channel_sessions")
    .select("status,archived_at,consecutive_health_fails,last_health_check_at")
    .eq("organization_id", organizationId);
  if (error) return indisponivel("canais", "estado das conexões", links);
  const canais = data ?? [];
  const ativos = canais.filter((canal) => !canal.archived_at);
  const comProblema = ativos.filter(
    (canal) => canal.status.toUpperCase() !== "WORKING" || canal.consecutive_health_fails > 0,
  ).length;
  const problemas: string[] = [];
  if (ativos.length === 0) problemas.push("Não existe conexão ativa nesta organização.");
  if (comProblema > 0) problemas.push(`${comProblema} conexão(ões) ativa(s) indicam problema.`);
  return {
    tipo: "canais",
    estado: "verificado",
    canais: {
      total: canais.length,
      funcionando: ativos.length - comProblema,
      com_problema: comProblema,
      arquivados: canais.length - ativos.length,
    },
    problemas_encontrados: problemas,
    verificacoes_indisponiveis: [],
    links_seguros: links,
  };
}

async function diagnosticarAgenda(
  db: ClienteDeLeitura,
  organizationId: string,
): Promise<DiagnosticoDaTela> {
  const links = [
    { rotulo: "Abrir agenda", href: "/app/agenda" },
    { rotulo: "Configurar tipos de agendamento", href: "/app/settings/tenant/agenda" },
  ];
  const { data, error } = await db
    .from("calendar_event_types")
    .select(COLUNAS_DO_TIPO_DE_AGENDAMENTO)
    .eq("organization_id", organizationId);
  if (error) {
    const verificacao = ["42703", "PGRST204"].includes(error.code)
      ? "A consulta usada pela tela de agendamentos encontrou uma coluna indisponível. Peça à administração para conferir a versão do banco e as migrations da instalação."
      : "tipos de agendamento";
    return indisponivel("agenda", verificacao, links);
  }
  const tipos = data ?? [];
  const ativos = tipos.filter((tipo) => tipo.is_active);
  const semResponsavel = ativos.filter((tipo) => !tipo.service_enabled && !tipo.default_owner_user_id);
  const lembretesSemCanal = ativos.filter(
    (tipo) => tipo.reminder_enabled && !tipo.reminder_channel_session_id,
  ).length;
  const problemas: string[] = [];
  if (ativos.length === 0) problemas.push("Não existe tipo de agendamento ativo.");
  if (semResponsavel.length > 0) {
    problemas.push(`${semResponsavel.length} tipo(s) ativo(s) não possuem responsável padrão.`);
    for (const tipo of semResponsavel.slice(0, 5)) {
      links.push({ rotulo: tipo.name, href: `/app/settings/tenant/agenda#tipo-${tipo.id}` });
    }
  }
  if (lembretesSemCanal > 0) {
    problemas.push(`${lembretesSemCanal} tipo(s) têm lembrete ligado sem canal selecionado.`);
  }
  return {
    tipo: "agenda",
    estado: "verificado",
    agenda: {
      tipos_ativos: ativos.length,
      tipos_inativos: tipos.length - ativos.length,
      tipos_ativos_sem_responsavel: semResponsavel.length,
      lembretes_sem_canal: lembretesSemCanal,
    },
    problemas_encontrados: problemas,
    verificacoes_indisponiveis: [],
    links_seguros: links,
  };
}

/**
 * Porta única dos diagnósticos contextuais. Ela recebe a organização resolvida
 * pela sessão, nunca pelo navegador, e cada adaptador repete o filtro de tenant.
 */
export async function diagnosticarTela(
  db: ClienteDeLeitura,
  organizationId: string,
  tela: TelaSegura,
): Promise<DiagnosticoDaTela | null> {
  if (!tela.pode_diagnosticar) return null;
  switch (tela.id) {
    case "agente":
      return diagnosticarTelaDoAgente(db, organizationId, tela);
    case "followup":
      return diagnosticarFollowup(db, organizationId, tela);
    case "automacao":
      return diagnosticarAutomacao(db, organizationId, tela);
    case "studio":
      return diagnosticarStudio(db, organizationId, tela);
    case "agenda":
      return diagnosticarAgenda(db, organizationId);
    case "configuracoes":
      return tela.caminho === "/app/connections"
        ? diagnosticarCanais(db, organizationId)
        : null;
    default:
      return null;
  }
}
