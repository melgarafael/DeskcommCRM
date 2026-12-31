import type { Funcao } from "./contratos";

/**
 * O que cada função pode chamar. Lista positiva: ferramenta fora daqui não existe para o trabalhador.
 * Ferramenta de escrita do CRM não entra em função nenhuma: mudar é por proposta (`trabalho_propor`).
 * As do CRM são só as que a porta oferece (`LEITURAS_DO_CRM_PARA_TRABALHADOR`); negócio e conversa saem pelas `trabalho_*`.
 */
const ROTULOS = {
  trabalho_ver: "Ver a tarefa e o que já foi feito",
  trabalho_comentar: "Comentar na tarefa",
  trabalho_perguntar: "Fazer uma pergunta para a equipe",
  trabalho_guardar_ponto: "Guardar o ponto do trabalho",
  trabalho_concluir: "Entregar o resultado",
  trabalho_equipe: "Ver a equipe de trabalhadores",
  trabalho_delegar: "Passar parte do trabalho a outro trabalhador",
  trabalho_acompanhar: "Acompanhar as partes delegadas",
  trabalho_conversas_proximas: "Receber as próximas conversas da análise",
  trabalho_ler_conversa: "Ler uma conversa da análise",
  trabalho_metrica: "Consultar um número do sistema",
  trabalho_entregar_analise: "Entregar a análise",
  trabalho_ver_configuracao: "Ver a configuração de agentes, funis e agenda",
  trabalho_prever: "Ver o efeito de uma mudança antes de propor",
  trabalho_propor: "Preparar uma mudança para aprovação",
  trabalho_buscar_negocios: "Buscar negócios",
  trabalho_ensaiar: "Testar uma mudança no agente",
  trabalho_ver_ensaio: "Ver o resultado de um teste",
  trabalho_avaliar: "Medir o resultado de uma mudança",
  crm_count_conversations: "Contar conversas",
  crm_count_leads: "Contar negócios",
  crm_get_pipeline_forecast: "Ver a previsão do funil",
  crm_get_queue_status: "Ver a fila de atendimento",
  crm_list_event_types: "Ver os tipos de agendamento",
  crm_list_message_templates: "Ver os modelos de mensagem",
  crm_list_pipelines: "Ver os funis",
  crm_list_stages: "Ver as etapas dos funis",
  crm_list_tags: "Ver as etiquetas",
  crm_search_products: "Buscar produtos",
} as const;

export type FerramentaDeTrabalhador = keyof typeof ROTULOS;

const DE_TODAS = [
  "trabalho_ver",
  "trabalho_comentar",
  "trabalho_perguntar",
  "trabalho_guardar_ponto",
  "trabalho_concluir",
] as const satisfies readonly FerramentaDeTrabalhador[];

export const PERFIS: Record<Funcao, readonly FerramentaDeTrabalhador[]> = {
  coordenador: [
    ...DE_TODAS,
    "trabalho_equipe",
    "trabalho_delegar",
    "trabalho_acompanhar",
    "crm_count_conversations",
    "crm_count_leads",
    "crm_get_queue_status",
    "crm_list_pipelines",
    "crm_list_stages",
  ],
  analista: [
    ...DE_TODAS,
    "trabalho_conversas_proximas",
    "trabalho_ler_conversa",
    "trabalho_metrica",
    "trabalho_entregar_analise",
    "trabalho_avaliar",
    "crm_count_conversations",
    "crm_count_leads",
    "crm_get_pipeline_forecast",
    "crm_get_queue_status",
    "crm_list_pipelines",
    "crm_list_stages",
    "crm_list_tags",
  ],
  treinador: [
    ...DE_TODAS,
    "trabalho_ver_configuracao",
    "trabalho_prever",
    "trabalho_propor",
    "trabalho_ensaiar",
    "trabalho_ver_ensaio",
    "crm_list_event_types",
    "crm_list_message_templates",
    "crm_list_pipelines",
    "crm_list_stages",
    "crm_search_products",
  ],
  operador: [
    ...DE_TODAS,
    "trabalho_ver_configuracao",
    "trabalho_prever",
    "trabalho_propor",
    "trabalho_buscar_negocios",
    "trabalho_avaliar",
    "crm_count_leads",
    "crm_get_pipeline_forecast",
    "crm_list_event_types",
    "crm_list_message_templates",
    "crm_list_pipelines",
    "crm_list_stages",
    "crm_list_tags",
  ],
  testador: [
    ...DE_TODAS,
    "trabalho_ensaiar",
    "trabalho_ver_ensaio",
  ],
  // Roda no projeto isolado dele, sem acesso ao CRM.
  contribuidor: [],
};

export function ferramentasDasFuncoes(funcoes: readonly Funcao[]): FerramentaDeTrabalhador[] {
  return [...new Set(funcoes.flatMap((f) => PERFIS[f] ?? []))];
}

/** O que a execução pode chamar: o das funções, recortado pelo trabalhador e pela tarefa. Nulo não recorta. */
export function ferramentasDaExecucao(
  funcoes: readonly Funcao[],
  doTrabalhador: readonly string[] | null,
  daTarefa: readonly string[] | null,
): FerramentaDeTrabalhador[] {
  return ferramentasDasFuncoes(funcoes).filter((f) => (doTrabalhador?.includes(f) ?? true) && (daTarefa?.includes(f) ?? true));
}

export const rotuloDaFerramenta = (nome: FerramentaDeTrabalhador): string => ROTULOS[nome];
