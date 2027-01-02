import type { createAdminClient } from "@/lib/supabase/admin";

import type {
  Autonomia,
  CategoriaDeAchado,
  ChaveDeMetrica,
  ChaveDeOperacao,
  Cobertura,
  Funcao,
  RetratoDeMetrica,
  SituacaoDaProposta,
  SITUACOES_DO_ENSAIO,
  TipoDeTarefa,
  TipoDeVinculo,
  Prioridade,
  ModoDeLeitura,
} from "../contratos";
import type { AchadoMonitorado, AchadoRecusado } from "../analise/retorno-da-equipe";
import type { RetornoNoTempo } from "../operacoes/retorno-no-tempo";
import type { Previsao } from "../operacoes/tipos";
import type { CasoEscrito, EnsaioDetalhe } from "../respostas";

/**
 * Quem chama, conferido no banco NESTA chamada (`fn_trabalhadores_abrir_chamada`), nunca vindo dos
 * argumentos. `admin` ignora RLS: o serviço filtra `orgId` sempre e confere contato pessoal.
 */
export interface CtxDoTrabalhador {
  admin: ReturnType<typeof createAdminClient>;
  orgId: string;
  requestId: string;
  execucaoId: string;
  tokenId: string;
  tarefaId: string;
  trabalhadorId: string;
  /** A pessoa que pediu a tarefa. É o `ator` da prévia de uma operação. */
  autor: string;
  papel: "manager" | "admin";
  funcoes: Funcao[];
  autonomia: Autonomia;
}

/** Recusa com código fechado: volta ao programa como `{ erro, mensagem, detalhes? }`. Nunca carrega texto de cliente. */
export class RecusaDoServico extends Error {
  constructor(
    public readonly codigo: string,
    public readonly mensagem?: string,
    /** O que corrigir no pedido: campo e código. */
    public readonly detalhes?: Record<string, unknown>,
  ) {
    super(codigo);
    this.name = "RecusaDoServico";
  }
}

export interface MensagemLida {
  id: string;
  de: "cliente" | "ia" | "pessoa";
  em: string;
  /** `null`: sem texto (só anexo) ou apagada. */
  texto: string | null;
  /** Tipo do anexo que não foi lido. Nunca o endereço dele. */
  anexo?: string;
}

/**
 * Uma página da conversa, da mais antiga para a mais nova, sem salto dentro da execução: a prova de um
 * achado vale do começo ao fim do trecho lido. O serviço grava `trabalhadores_leituras` antes de devolver.
 */
export interface PaginaDeConversa {
  conversation_id: string;
  mensagens: MensagemLida[];
  /** Esta página chega ao fim do que há para ler nesta tarefa. */
  terminou: boolean;
}

export interface LoteDeConversas {
  conversas: { conversation_id: string; ordem: number; mensagens: number | null; ja_lidas: number }[];
  cobertura: Cobertura;
  tem_mais: boolean;
  /** O que a equipe respondeu às análises anteriores. Texto de cliente, como o da conversa. */
  recusados: AchadoRecusado[];
  monitorados: AchadoMonitorado[];
}

export interface AnaliseEntregue {
  titulo: string;
  resumo: string;
  metricas: string[];
  achados: {
    categoria: CategoriaDeAchado;
    titulo: string;
    explicacao: string;
    provas: { conversation_id: string; message_id: string }[];
    monitorados_que_apareceram: string[];
  }[];
  monitorados_que_nao_apareceram: string[];
}

export const ALVOS_DE_CONFIGURACAO = [
  "agente", "funil", "agenda", "retorno", "memoria", "conhecimento", "operacao",
] as const;
export type AlvoDeConfiguracao = (typeof ALVOS_DE_CONFIGURACAO)[number];

export type PropostaCriada =
  | {
      criada: true;
      proposta_id: string;
      /** `aprovada` só quando o mandato que a pessoa deu ao criar a tarefa cobre tudo: decide o servidor. */
      situacao: Extract<SituacaoDaProposta, "em_revisao" | "aprovada">;
      itens_total: number;
      itens_fora: number;
    }
  | { criada: false; impedimentos: Previsao["impedimentos"] };

export interface FiltroDeNegocios {
  pipeline_id?: string;
  etapa_id?: string;
  situacao: "aberto" | "ganho" | "perdido";
  parado_ha_dias?: number;
  sem_proximo_passo?: boolean;
  limite: number;
  cursor?: string;
}
export interface NegocioEncontrado {
  negocio_id: string;
  titulo: string | null;
  pipeline_id: string;
  etapa_id: string;
  etapa: string | null;
  valor_cents: number | null;
  moeda: string | null;
  /** Último movimento do negócio ou, sem nenhum, a criação dele: o mesmo relógio da rotina de negócio parado. */
  parado_desde: string | null;
}

export interface TarefaDelegada {
  titulo: string;
  pedido: string;
  tipo: Exclude<TipoDeTarefa, "contribuir">;
  trabalhador_id?: string;
  objetivo?: string;
  criterio?: string;
  prioridade: Prioridade;
  de?: string;
  ate?: string;
  modo_de_leitura?: ModoDeLeitura;
  autonomia?: Autonomia;
  verba_centavos?: number;
  ferramentas?: string[];
  depende_de: string[];
  vinculos: { tipo: TipoDeVinculo; alvo_id: string }[];
}

/**
 * O que cada ferramenta espera, uma função por serviço. Recusa de regra é `RecusaDoServico`; qualquer
 * outro erro vira falha interna, sem detalhe. Não existe aqui decidir, aplicar nem reverter proposta:
 * isso é de pessoa, pela tela.
 */
export interface ServicosDoTrabalhador {
  // Do banco (`servicos-do-banco.ts`)
  verTrabalho(ctx: CtxDoTrabalhador): Promise<Record<string, unknown>>;
  comentar(ctx: CtxDoTrabalhador, e: { tipo: "comentario" | "pergunta"; texto: string }): Promise<{ comentario_id: string }>;
  guardarPonto(ctx: CtxDoTrabalhador, e: { ponto: Record<string, unknown> }): Promise<void>;
  concluir(ctx: CtxDoTrabalhador, e: { titulo: string; resumo: string; texto?: string }): Promise<{ entrega_id: string | null }>;
  verEquipe(ctx: CtxDoTrabalhador): Promise<Record<string, unknown>>;
  delegar(ctx: CtxDoTrabalhador, e: TarefaDelegada): Promise<{ tarefa_id: string }>;
  acompanhar(ctx: CtxDoTrabalhador): Promise<Record<string, unknown>>;

  // Análise e métricas
  /** As conversas da seleção desta tarefa que ainda faltam ler. Na primeira chamada, congela a seleção. */
  conversasProximas(ctx: CtxDoTrabalhador, e: { limite: number; listas: boolean }): Promise<LoteDeConversas>;
  /** Continua de onde esta tarefa parou; `do_inicio` relê desde o começo do trecho da tarefa. */
  lerConversa(ctx: CtxDoTrabalhador, e: { conversation_id: string; do_inicio: boolean }): Promise<PaginaDeConversa>;
  /** Calcula no servidor e grava em `trabalhadores_metricas`. Sem datas, usa o período da tarefa. */
  medir(ctx: CtxDoTrabalhador, e: { metrica: ChaveDeMetrica; de?: string; ate?: string; pipeline_id?: string }): Promise<RetratoDeMetrica>;
  /** Grava relatório, achados, provas e a entrega. `metricas`: ids de retratos desta tarefa. */
  entregarAnalise(ctx: CtxDoTrabalhador, e: AnaliseEntregue): Promise<{ analise_id: string; achados: number; cobertura: Cobertura }>;
  /** Marca o que medir depois da mudança, com o grupo congelado na hora. */
  avaliar(ctx: CtxDoTrabalhador, e: { proposta_id?: string; indicador: ChaveDeMetrica; dias: number }): Promise<{ avaliacao_id: string; medir_em: string; grupo_total: number }>;

  // Propostas e ensaios
  /** Sem `id`, a lista; com `id`, o detalhe e a versão. Em `operacao`: as permitidas às funções e, com `operacao`, o formato do conteúdo dela. */
  verConfiguracao(ctx: CtxDoTrabalhador, e: { alvo: AlvoDeConfiguracao; id?: string; operacao?: ChaveDeOperacao }): Promise<Record<string, unknown>>;
  /** Sem escrita. Confere `operacao.funcoes` contra `ctx.funcoes`: fora disso, `operacao_fora_da_funcao`. */
  prever(ctx: CtxDoTrabalhador, e: { operacao: ChaveDeOperacao; conteudo: Record<string, unknown> }): Promise<Previsao & { no_tempo?: RetornoNoTempo[] }>;
  /** Prevê de novo no servidor e grava em revisão. Mesma conferência de função. */
  propor(ctx: CtxDoTrabalhador, e: {
    operacao: ChaveDeOperacao;
    titulo: string;
    justificativa: string;
    conteudo: Record<string, unknown>;
    achado_id?: string;
    substitui_id?: string;
  }): Promise<PropostaCriada>;
  ensaiar(ctx: CtxDoTrabalhador, e: ({ proposta_id: string } | { agent_id: string; versao_candidata_id: string }) & { casos?: CasoEscrito[] }): Promise<{
    ensaio_id: string;
    /** Falso: a tarefa já voltou o máximo de vezes, e o resultado deste teste não a acorda. */
    volta_com_o_resultado: boolean;
    situacao: (typeof SITUACOES_DO_ENSAIO)[number];
  }>;
  /** Só ensaio desta tarefa, da mesma árvore de tarefas ou de proposta dela. */
  verEnsaio(ctx: CtxDoTrabalhador, e: { ensaio_id: string }): Promise<EnsaioDetalhe>;

  // Negócios
  buscarNegocios(ctx: CtxDoTrabalhador, e: FiltroDeNegocios): Promise<{ negocios: NegocioEncontrado[]; cursor: string | null; total: number | null }>;
}
