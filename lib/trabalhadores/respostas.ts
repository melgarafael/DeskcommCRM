import { z } from "zod";

import {
  DECISOES,
  EVENTOS_DE_ROTINA,
  FUNCOES,
  LIMITES,
  MODALIDADES,
  MODOS_DE_LEITURA,
  PERIODICIDADES,
  PROGRAMAS,
  TAREFA_ENCERRADA,
  TIPOS_DE_TAREFA,
  criarTarefaSchema,
  type Autonomia,
  type CategoriaDeAchado,
  type CausaDaFalha,
  type ChaveDeMetrica,
  type ChaveDeOperacao,
  type ClasseDeEfeito,
  type Cobertura,
  type Decisao,
  type EventoDeRotina,
  type Funcao,
  type GRAUS_DE_EVIDENCIA,
  type Mandato,
  type Modalidade,
  type ModoDeLeitura,
  type MotivoDeEncerramento,
  type OrigemDaTarefa,
  type Prioridade,
  type Programa,
  type RECOMENDACOES,
  type RetratoDeMetrica,
  type SITUACOES_DA_AVALIACAO,
  type SITUACOES_DO_DISPARO,
  type SITUACOES_DO_ENSAIO,
  type SituacaoDaConta,
  type SituacaoDaExecucao,
  type SituacaoDaLeitura,
  type SituacaoDaProposta,
  type SituacaoDaTarefa,
  type SituacaoDoAchado,
  type SituacaoDoItem,
  type TipoDeComentario,
  type TipoDeEntrega,
  type TipoDeEvento,
  type TipoDeTarefa,
  type TipoDeVinculo,
} from "./contratos";
import type { VersaoDoAgente } from "./analise/versao";
import type { RetornoNoTempo } from "./operacoes/retorno-no-tempo";

/**
 * Corpo de `data` em cada resposta de `/api/v1/trabalhadores` e corpo dos pedidos que não estão em
 * `contratos.ts`. Rotas e telas importam daqui. Sem import de servidor.
 *
 * Regras: `null` em número é "não medido", nunca zero. Instante é ISO com fuso; dinheiro em
 * centésimos ou micros de dólar conforme o sufixo. Texto escrito por pessoa ou trabalhador vem
 * `null` depois de redigido. Listas trazem `meta: { cursor, has_more }`; `?cursor=` pede a próxima.
 */
export interface Pagina<T> {
  data: T[];
  meta?: { cursor?: string | null; has_more?: boolean; total?: number };
}
export interface Unico<T> {
  data: T;
}

/** `nome: null` = pessoa ou trabalhador que não existe mais. */
export interface Referencia {
  id: string;
  nome: string | null;
}

export interface Consumo {
  entrada: number | null;
  entrada_em_cache: number | null;
  saida: number | null;
  custo_microdolares: number | null;
  chamadas: number;
  duracao_segundos: number | null;
}

// ── Tarefas ──────────────────────────────────────────────────────────────────

/** GET /tarefas?filtro=&situacao=&trabalhador_id=&busca=&raiz=1&cursor=&limit= */
export const FILTROS_DE_TAREFA = ["todas", "minhas_decisoes", "bloqueadas", "em_execucao", "acompanhando"] as const;
export type FiltroDeTarefa = (typeof FILTROS_DE_TAREFA)[number];

/** Por que uma tarefa na fila não começa sozinha, na ordem em que a pessoa resolve. */
export const FALTAS_PARA_COMECAR = ["sem_trabalhador", "trabalhador_pausado", "programa_parado", "sem_conta", "limite_da_conta"] as const;
export type FaltaParaComecar = (typeof FALTAS_PARA_COMECAR)[number];

/** O que segura a tarefa, lido na hora. */
export interface PendenciasDaTarefa {
  /** Perguntas abertas mais propostas em revisão nesta tarefa. */
  decisoes_pendentes: number;
  /** Mudanças que o sistema não sabe se entraram, ou se foram desfeitas. */
  sem_confirmacao: number;
  /** Há proposta desta tarefa aprovada ou sendo aplicada. */
  aplicando: boolean;
}
type ComPendencias = PendenciasDaTarefa & { situacao: SituacaoDaTarefa };
/** A tarefa aberta que a pessoa precisa olhar. A mesma regra que `ESPERA_VOCE`, no servidor. */
export const esperaVoce = (x: ComPendencias) => !TAREFA_ENCERRADA.includes(x.situacao) && (x.decisoes_pendentes > 0 || x.sem_confirmacao > 0);
/** Em revisão sem nada para a pessoa: quem age agora é o sistema. */
export const comOSistema = (x: ComPendencias) => x.situacao === "em_revisao" && !esperaVoce(x);

export interface TarefaResumo extends PendenciasDaTarefa {
  id: string;
  titulo: string | null;
  tipo: TipoDeTarefa;
  situacao: SituacaoDaTarefa;
  motivo: MotivoDeEncerramento | null;
  prioridade: Prioridade;
  prazo_em: string | null;
  origem: OrigemDaTarefa;
  trabalhador: Referencia | null;
  autor: Referencia | null;
  tarefa_mae_id: string | null;
  filhas_total: number;
  filhas_encerradas: number;
  /** Só na fila, lido na hora. Nulo: nada falta, e ela começa quando chegar a vez. */
  falta: FaltaParaComecar | null;
  /** Com `limite_da_conta`, quando a conta volta e a tarefa continua sozinha. Nulo: o fornecedor não disse. */
  falta_ate: string | null;
  criada_em: string;
  atualizada_em: string;
  encerrada_em: string | null;
  /** Só na lista: a que ela se refere. `mais` conta os outros vínculos. Nulo ou ausente = nada para dizer. */
  sobre?: { nome: string; mais: number } | null;
}

/** De que conversa com o Assistente o pedido saiu. Só ids e a tela: as respostas dele não são guardadas. */
export const conversaDoAssistenteSchema = z.strictObject({
  id: z.uuid(),
  caminho: z.string().max(200).regex(/^\/app(?:\/[\w-]+)*$/),
  conversa_id: z.uuid().optional(),
});
export type ConversaDoAssistente = z.infer<typeof conversaDoAssistenteSchema>;
/** Corpo de POST /tarefas. */
export const pedirTarefaSchema = criarTarefaSchema.extend({ assistente: conversaDoAssistenteSchema.optional() });
export type PedirTarefa = z.input<typeof pedirTarefaSchema>;
/** GET /assistente/[id]: as tarefas que a própria pessoa pediu nesta conversa com o Assistente. */
export interface TarefaDoAssistente extends PendenciasDaTarefa {
  id: string;
  titulo: string | null;
  situacao: SituacaoDaTarefa;
  /** O que a equipe concluiu; `null` enquanto não há ou depois de apagado. */
  resultado: string | null;
}

export interface VinculoDaTarefa {
  tipo: TipoDeVinculo;
  alvo_id: string;
  /** Nome para mostrar; `null` quando o alvo saiu do alcance. */
  rotulo: string | null;
}

export interface ComentarioDaTarefa {
  id: string;
  tipo: TipoDeComentario;
  texto: string | null;
  autor: Referencia | null;
  trabalhador: Referencia | null;
  responde_a: string | null;
  /** Só em `pergunta`: ainda espera resposta. */
  aberta: boolean;
  criado_em: string;
}

export interface EntregaDaTarefa {
  id: string;
  tarefa_id: string;
  tipo: TipoDeEntrega;
  titulo: string | null;
  resumo: string | null;
  /** Id da análise, proposta, ensaio ou avaliação. `null` em texto e contribuição. */
  ref_id: string | null;
  /** Só em `texto` e `contribuicao`. */
  texto: string | null;
  criada_em: string;
}

export interface ExecucaoDaTarefa {
  id: string;
  tentativa: number;
  situacao: SituacaoDaExecucao;
  motivo: MotivoDeEncerramento | null;
  /** Só em `erro_do_programa`, e só quando o executor soube dizer. O número é o código de saída ou a última resposta ao pedido feito à IA, do fornecedor ou do CRM. */
  causa: { codigo: CausaDaFalha; numero: number | null } | null;
  programa: Programa | null;
  modalidade: Modalidade | null;
  modelo: string | null;
  consumo: Consumo;
  teto_de_chamadas: number | null;
  continua_de: string | null;
  ultimo_sinal_em: string | null;
  prazo_em: string | null;
  criada_em: string;
  iniciada_em: string | null;
  encerrada_em: string | null;
}

/** Tarefa ligada a outra: o bastante para o nome e o selo. */
export type TarefaLigada = PendenciasDaTarefa & Pick<TarefaResumo, "id" | "titulo" | "situacao">;

/** GET /tarefas/[id] */
/** O teste que um trabalhador pediu: a tarefa espera por ele, ou voltou para ler o resultado. */
export interface TesteQueVolta {
  ensaio_id: string;
  situacao: (typeof SITUACOES_DO_ENSAIO)[number];
  momento: "esperando" | "lendo";
}
export interface TarefaDetalhe extends TarefaResumo {
  pedido: string | null;
  objetivo: string | null;
  criterio: string | null;
  resumo_final: string | null;
  autonomia: Autonomia;
  /** Dias civis no fuso da empresa, os dois inclusivos. */
  de: string | null;
  ate: string | null;
  modo_de_leitura: ModoDeLeitura | null;
  /** O limite da tarefa: nulo não limita; `nome: null` = apagado. */
  canal: { nome: string | null } | null;
  funil: { nome: string | null } | null;
  verba_centavos: number | null;
  gasto_microdolares: number | null;
  mandato: Mandato | null;
  rotina: { id: string; titulo: string | null } | null;
  mae: TarefaLigada | null;
  filhas: TarefaResumo[];
  dependencias: TarefaLigada[];
  dependentes: TarefaLigada[];
  /** Com `origem: "assistente"`, só para quem fez o pedido: o caminho de volta à conversa com o Assistente. */
  assistente?: ConversaDoAssistente | null;
  /** Com `origem: "achado"`: o achado lido na hora. O pedido guarda só a frase fixa, nunca o texto dele. */
  achado?: { id: string; analise_id: string; titulo: string | null; texto: string | null; situacao: SituacaoDoAchado } | null;
  vinculos: VinculoDaTarefa[];
  comentarios: ComentarioDaTarefa[];
  entregas: EntregaDaTarefa[];
  propostas: PropostaResumo[];
  execucoes: ExecucaoDaTarefa[];
  consumo: Consumo;
  teste?: TesteQueVolta | null;
  /** Último evento já refletido aqui: ponto de partida de `eventos?depois=`. */
  evento_seq: number;
  acoes_permitidas: AcaoDaTarefa[];
}

/** GET /tarefas/[id]/eventos?depois=<seq>, em ordem crescente, até 200 por vez. */
export interface EventoDaTarefa {
  seq: number;
  tipo: TipoDeEvento;
  ator: "pessoa" | "trabalhador" | "servidor";
  ator_nome: string | null;
  execucao_id: string | null;
  /** Só códigos, ids e contagens. */
  dados: Record<string, string | number | boolean | null>;
  em: string;
}
export interface EventosDaTarefa {
  eventos: EventoDaTarefa[];
  /** Sequência a mandar na próxima consulta. */
  ultimo_seq: number;
  tem_mais: boolean;
  situacao: SituacaoDaTarefa;
}

export const ACOES_DA_TAREFA = ["pausar", "retomar", "cancelar", "atribuir"] as const;
export type AcaoDaTarefa = (typeof ACOES_DA_TAREFA)[number];
export const acaoDaTarefaSchema = z
  .strictObject({ acao: z.enum(ACOES_DA_TAREFA), trabalhador_id: z.uuid().optional() })
  .refine((v) => (v.acao === "atribuir") === (v.trabalhador_id !== undefined), { path: ["trabalhador_id"] });
export type PedidoDeAcao = z.infer<typeof acaoDaTarefaSchema>;

export const comentarSchema = z.strictObject({
  tipo: z.enum(["comentario", "resposta", "pedido_de_ajuste"]).default("comentario"),
  texto: z.string().trim().min(1).max(4000),
  responde_a: z.uuid().optional(),
});
export type PedidoDeComentario = z.input<typeof comentarSchema>;

/** Resposta de POST /tarefas, /acoes, /virar-rotina, /comentarios e demais criações. */
export interface Criado {
  id: string;
}
export interface TarefaMudou {
  id: string;
  situacao: SituacaoDaTarefa;
}

/** GET /contribuicoes/[id]/pedido (admin): o arquivo que a pessoa leva ao servidor. */
export interface PedidoDeContribuicao {
  nome: string;
  conteudo: string;
}
/** POST /contribuicoes/[id]/resultado (admin): o que voltou de lá. */
export const resultadoDaContribuicaoSchema = z.strictObject({
  pesquisa: z.string().trim().min(20).max(60_000),
  minuta: z.string().trim().max(30_000).optional(),
  testes: z.string().trim().max(30_000).optional(),
});
export type ResultadoDaContribuicao = z.infer<typeof resultadoDaContribuicaoSchema>;

// ── Executor, contas e configuração ──────────────────────────────────────────

export interface EstadoDoPrograma {
  programa: Programa;
  modalidade: Modalidade;
  saudavel: boolean;
  /** Último sinal chegou há pouco. Falso = o servidor não responde. */
  respondendo: boolean;
  visto_em: string | null;
  versao_do_programa: string | null;
  conta: SituacaoDaConta | null;
  conta_valida_ate: string | null;
}

/** GET /contas */
export interface ContaConectada {
  id: string;
  programa: Programa;
  modalidade: Modalidade;
  situacao: SituacaoDaConta;
  titular: Referencia;
  /** A conta é de quem está vendo: só o titular conecta e cria tarefa com ela. */
  minha: boolean;
  /** O titular, ou quem administra a empresa. */
  posso_desconectar: boolean;
  conectada_em: string | null;
  valida_ate: string | null;
  trabalhadores: number;
}
export interface ContasEExecutor {
  contas: ContaConectada[];
  /** Vazio = o executor nunca deu sinal nesta instalação. */
  executores: EstadoDoPrograma[];
  /** Chaves de API já cadastradas em Provedores de IA, sem o segredo. */
  chaves: { id: string; fornecedor: "anthropic" | "openai"; rotulo: string }[];
}
/** POST /contas. `conta`: vincula à pessoa o login já feito no servidor. DELETE /contas?id=<uuid>. */
export const conectarContaSchema = z
  .strictObject({
    programa: z.enum(PROGRAMAS),
    modalidade: z.enum(MODALIDADES),
    credential_id: z.uuid().optional(),
    /** O código que o servidor mostra depois do login: prova que quem liga a conta é quem entrou nela. */
    codigo: z
      .string()
      .max(40)
      .transform((v) => v.replace(/[\s-]/g, "").toUpperCase())
      .pipe(z.string().regex(/^[A-Z0-9]{10}$/))
      .optional(),
    ciente: z.literal(true),
  })
  .refine((v) => (v.modalidade === "chave") === (v.credential_id !== undefined), { path: ["credential_id"] })
  .refine((v) => (v.modalidade === "conta") === (v.codigo !== undefined), { path: ["codigo"] });
export type ConectarConta = z.infer<typeof conectarContaSchema>;

/** GET/PUT /configuracao (admin). O GET responde também desligado, para a tela que liga. */
export interface ConfiguracaoDosTrabalhadores {
  ativa: boolean;
  execucoes_por_dia: number;
  custo_por_mes_centavos: number;
  espera_longa_minutos: number;
  /** Id do canal → minutos. Canal fora daqui usa `espera_longa_minutos`. */
  espera_longa_por_canal: Record<string, number>;
  /** Só anda o tempo dentro dos horários das filas e de quem atende. */
  espera_so_no_horario: boolean;
  uso: { execucoes_hoje: number; custo_no_mes_microdolares: number | null };
}
export const configuracaoSchema = z.strictObject({
  ativa: z.boolean(),
  execucoes_por_dia: z.number().int().min(LIMITES.execucoesPorDia.min).max(LIMITES.execucoesPorDia.max).optional(),
  custo_por_mes_centavos: z.number().int().min(LIMITES.custoPorMes.min).max(LIMITES.custoPorMes.max).optional(),
  espera_longa_minutos: z.number().int().min(5).max(1440).optional(),
  espera_longa_por_canal: z
    .record(z.uuid(), z.number().int().min(5).max(1440))
    .refine((v) => Object.keys(v).length <= 200)
    .optional(),
  espera_so_no_horario: z.boolean().optional(),
});
export type MudarConfiguracao = z.infer<typeof configuracaoSchema>;

// ── Início ───────────────────────────────────────────────────────────────────

export type Pendencia =
  | { tipo: "pergunta"; id: string; tarefa_id: string; titulo: string | null; texto: string | null; em: string }
  | { tipo: "proposta"; id: string; tarefa_id: string; titulo: string | null; papel_para_aprovar: "manager" | "admin"; em: string }
  | { tipo: "sem_confirmacao"; id: string; tarefa_id: string; titulo: string | null; em: string }
  | { tipo: "contribuicao"; id: string; tarefa_id: string; titulo: string | null; em: string }
  | { tipo: "tarefa_falhou"; id: string; tarefa_id: string; titulo: string | null; motivo: MotivoDeEncerramento | null; em: string }
  | { tipo: "rotina_pausada"; id: string; tarefa_id: null; titulo: string | null; motivo: string | null; em: string }
  | { tipo: "conta"; id: string; tarefa_id: null; titulo: null; programa: Programa; situacao: SituacaoDaConta; valida_ate: string | null; em: string };

/**
 * GET /inicio?desde=<instante>. Só lê: quem lembra a última visita é o navegador da pessoa, que manda
 * `desde`; ausente = primeira visita, e `mudancas` vem com `desde: null` e sem itens.
 */
export interface InicioDosTrabalhadores {
  primeiro_uso: { executor: boolean; conta: boolean; trabalhador: boolean; tarefa: boolean };
  executores: EstadoDoPrograma[];
  precisa_de_voce: Pendencia[];
  trabalhando_agora: (TarefaResumo & { iniciada_em: string | null; lidas: number | null; a_ler: number | null })[];
  na_fila: number;
  proxima_rotina: { id: string; titulo: string | null; em: string } | null;
  entregas: (EntregaDaTarefa & { tarefa_titulo: string | null; trabalhador: Referencia | null })[];
  mudancas: {
    desde: string | null;
    itens: { tipo: "tarefa_concluida" | "tarefa_falhou" | "proposta_aplicada" | "proposta_revertida" | "resultado_medido" | "resultado_piorou"; ref_id: string; titulo: string | null; em: string }[];
  };
}

// ── Equipe e modelos ─────────────────────────────────────────────────────────

const limitesDoTrabalhador = {
  limite_por_dia: z.number().int().min(LIMITES.execucoesPorDia.min).max(LIMITES.execucoesPorDia.max),
  minutos_por_execucao: z.number().int().min(LIMITES.minutosPorExecucao.min).max(LIMITES.minutosPorExecucao.max),
  chamadas_por_execucao: z.number().int().min(LIMITES.chamadasPorExecucao.min).max(LIMITES.chamadasPorExecucao.max),
  custo_por_execucao_centavos: z.number().int().min(LIMITES.custoPorExecucao.min).max(LIMITES.custoPorExecucao.max),
  custo_por_mes_centavos: z.number().int().min(LIMITES.custoPorMes.min).max(LIMITES.custoPorMes.max),
};
const camposDoTrabalhador = {
  nome: z.string().trim().min(2).max(60),
  funcoes: z.array(z.enum(FUNCOES)).min(1).max(FUNCOES.length),
  missao: z.string().trim().max(500).nullable(),
  instrucoes: z.string().trim().max(8000).nullable(),
  /** Nulo = tudo o que as funções permitem. */
  ferramentas: z.array(z.string().max(80)).max(200).nullable(),
  autonomia: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  programa: z.enum(PROGRAMAS),
  modalidade: z.enum(MODALIDADES),
  modelo: z.string().trim().max(80).nullable(),
  conta_id: z.uuid().nullable(),
  ...limitesDoTrabalhador,
};
/** POST /equipe */
export const criarTrabalhadorSchema = z
  .strictObject(camposDoTrabalhador)
  .partial()
  .required({ nome: true, funcoes: true });
export type CriarTrabalhador = z.infer<typeof criarTrabalhadorSchema>;
/** PATCH /equipe/[id]. `revisao` é a que a tela viu: outra no banco = 409. */
export const mudarTrabalhadorSchema = z
  .strictObject({ ...camposDoTrabalhador, ativo: z.boolean(), arquivado: z.boolean() })
  .partial()
  .extend({ revisao: z.number().int().min(1) });
export type MudarTrabalhador = z.infer<typeof mudarTrabalhadorSchema>;

export interface FerramentaDoPerfil {
  nome: string;
  rotulo: string;
}
export interface RevisaoDoTrabalhador {
  numero: number;
  autor: Referencia | null;
  criada_em: string;
  /** Nomes dos campos que mudaram; vazio na primeira. */
  campos: string[];
}
export interface Trabalhador {
  id: string;
  nome: string;
  ativo: boolean;
  funcoes: Funcao[];
  missao: string | null;
  instrucoes: string | null;
  ferramentas: string[] | null;
  /** Tudo o que as funções escolhidas permitem: opções da tela. */
  ferramentas_do_perfil: FerramentaDoPerfil[];
  autonomia: Autonomia;
  programa: Programa;
  modalidade: Modalidade;
  modelo: string | null;
  conta_id: string | null;
  limite_por_dia: number;
  minutos_por_execucao: number;
  chamadas_por_execucao: number;
  custo_por_execucao_centavos: number;
  custo_por_mes_centavos: number;
  revisao: number;
  modelo_de_origem: string | null;
  arquivado_em: string | null;
  atualizado_em: string;
  revisoes: RevisaoDoTrabalhador[];
  numeros: { tarefas_concluidas: number; em_andamento: number; achados_confirmados: number | null; achados_corrigidos: number | null };
}

/** GET /equipe/[id]/exportar e corpo de POST /equipe/importar. Sem id, conta nem dado de cliente. */
export const trabalhadorExportadoSchema = z.strictObject({
  formato: z.literal("trabalhador-de-ia"),
  versao: z.literal(1),
  trabalhador: z
    .strictObject({ ...camposDoTrabalhador, conta_id: z.null().optional() })
    .partial()
    .required({ nome: true, funcoes: true }),
});
export type TrabalhadorExportado = z.infer<typeof trabalhadorExportadoSchema>;

/** GET /modelos; POST /modelos/[id]/usar → Criado (o trabalhador). */
export interface ModeloDeTrabalhador {
  id: string;
  nome: string;
  segmento: string | null;
  descricao: string;
  funcoes: Funcao[];
  autonomia: Autonomia;
  tarefas_sugeridas: { titulo: string; pedido: string; tipo: TipoDeTarefa }[];
}

// ── Rotinas ──────────────────────────────────────────────────────────────────

const horarioSchema = z.strictObject({
  gatilho: z.literal("horario"),
  periodicidade: z.enum(PERIODICIDADES),
  /** 0 domingo a 6 sábado; só na semanal. */
  dia_semana: z.number().int().min(0).max(6).nullable().default(null),
  hora: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  fuso: z.string().min(1).max(60),
});
const eventoSchema = z.strictObject({
  gatilho: z.literal("evento"),
  evento: z.enum(EVENTOS_DE_ROTINA),
  /** Limiar do evento, por exemplo `{ dias: 3 }`: chaves em `LIMIAR_DO_EVENTO`. */
  parametros: z.record(z.string().max(40), z.union([z.number(), z.string().max(80), z.boolean()])).default({}),
});
/**
 * O limiar que a tela pergunta em cada evento e grava em `parametros`. Evento fora daqui não tem limiar.
 * `daEmpresa`: em branco, vale o que está na configuração da empresa.
 */
export const LIMIAR_DO_EVENTO: Partial<
  Record<EventoDeRotina, { chave: "dias" | "minutos" | "percentual"; padrao: number; min: number; max: number; daEmpresa?: true }>
> = {
  negocio_parado: { chave: "dias", padrao: 5, min: 1, max: 90 },
  cliente_aguardando: { chave: "minutos", padrao: 60, min: 5, max: 1440, daEmpresa: true },
  orcamento_sem_resposta: { chave: "dias", padrao: 3, min: 1, max: 90 },
  aumento_de_transferencias: { chave: "percentual", padrao: 20, min: 5, max: 500 },
  queda_de_conversao: { chave: "percentual", padrao: 20, min: 5, max: 100 },
};

/** POST /rotinas/previa */
export const gatilhoSchema = z.discriminatedUnion("gatilho", [horarioSchema, eventoSchema]);
export type Gatilho = z.infer<typeof gatilhoSchema>;

/** O limiar que vale: o pedido, dentro dos limites do evento, ou o padrão dele. `null`: não tem limiar, ou vale o da empresa. */
export function limiarDoGatilho(g: Gatilho): { chave: "dias" | "minutos" | "percentual"; valor: number } | null {
  const limiar = g.gatilho === "evento" ? LIMIAR_DO_EVENTO[g.evento] : undefined;
  if (g.gatilho !== "evento" || !limiar) return null;
  if (limiar.daEmpresa && g.parametros[limiar.chave] === undefined) return null;
  const pedido = Number(g.parametros[limiar.chave] ?? limiar.padrao);
  const valor = Number.isFinite(pedido) ? Math.round(pedido) : limiar.padrao;
  return { chave: limiar.chave, valor: Math.min(limiar.max, Math.max(limiar.min, valor)) };
}

/** Há quantos dias parado o acontecimento dispara; zero quando ele não conta em dias. */
function diasParado(g: Gatilho): number {
  const limiar = limiarDoGatilho(g);
  return limiar?.chave === "dias" ? limiar.valor : 0;
}
/** A última conversa de um negócio parado há N dias está N dias atrás: o olhar passa dela com folga. */
export const olharSugerido = (g: Gatilho): number => Math.min(90, diasParado(g) + 7);
export const olharCurto = (g: Gatilho, olhar: number): boolean => olhar <= Math.min(89, diasParado(g)) && olhar > 0;

export const criarRotinaSchema = z.strictObject({
  titulo: z.string().trim().min(3).max(140),
  pedido: z.string().trim().min(3).max(8000),
  tipo: z.enum(TIPOS_DE_TAREFA),
  trabalhador_id: z.uuid().nullable().default(null),
  gatilho: gatilhoSchema,
  /** Quantos dias para trás cada execução olha. */
  dias: z.number().int().min(1).max(90).default(7),
  modo_de_leitura: z.enum(MODOS_DE_LEITURA).nullable().default(null),
  max_alvos: z.number().int().min(1).max(LIMITES.itensPorLote).nullable().default(null),
  autonomia: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).default(2),
  canal_id: z.uuid().nullable().default(null),
  pipeline_id: z.uuid().nullable().default(null),
});
export type CriarRotina = z.input<typeof criarRotinaSchema>;
/** `versao` é a da rotina que a pessoa viu: outra no banco = 409. Obrigatória para trocar o texto. */
export const mudarRotinaSchema = z.strictObject({
  ...criarRotinaSchema.shape,
  trabalhador_id: z.uuid().nullable(),
  dias: z.number().int().min(1).max(90),
  modo_de_leitura: z.enum(MODOS_DE_LEITURA).nullable(),
  max_alvos: z.number().int().min(1).max(LIMITES.itensPorLote).nullable(),
  autonomia: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  canal_id: z.uuid().nullable(),
  pipeline_id: z.uuid().nullable(),
  ativa: z.boolean(),
  versao: z.string().min(16).max(128),
})
  .partial()
  .refine((v) => v.versao !== undefined || (v.titulo === undefined && v.pedido === undefined), { path: ["versao"] });
export type MudarRotina = z.input<typeof mudarRotinaSchema>;
/** POST /tarefas/[id]/virar-rotina → Criado (a rotina). O resto vem da tarefa. */
export const virarRotinaSchema = z.strictObject({
  titulo: z.string().trim().min(3).max(140).optional(),
  gatilho: gatilhoSchema,
});
export type VirarRotina = z.input<typeof virarRotinaSchema>;

/** GET /rotinas */
export interface Rotina {
  id: string;
  titulo: string | null;
  pedido: string | null;
  tipo: TipoDeTarefa;
  trabalhador: Referencia | null;
  gatilho: Gatilho;
  /** O limite da rotina. `nome: null` = apagado. */
  canal: Referencia | null;
  funil: Referencia | null;
  /** Reenviada tal e qual ao salvar: prova o que a pessoa viu. */
  versao: string;
  dias: number;
  modo_de_leitura: ModoDeLeitura | null;
  max_alvos: number | null;
  autonomia: Autonomia;
  ativa: boolean;
  motivo_pausa: string | null;
  falhas_seguidas: number;
  /** `null` em rotina por evento ou pausada. */
  proxima_em: string | null;
  ultimo_disparo: DisparoDaRotina | null;
  ultima_entrega: { id: string; titulo: string | null; tipo: TipoDeEntrega; ref_id: string | null; tarefa_id: string; criada_em: string } | null;
}
export interface PreviaDaRotina {
  /** Próximas datas; vazio em rotina por evento. */
  proximas: string[];
}
/** POST /rotinas/[id]/simular: o que aconteceria agora, sem criar tarefa. */
export interface SimulacaoDaRotina {
  dispararia: boolean;
  motivo: string | null;
  /** Nulo: a leitura parou no teto antes de separar o funil, e não há número que valha. */
  quantidade: number | null;
  /** A leitura parou no teto: há mais do que `quantidade`. */
  cortada: boolean;
  exemplos: { alvo_id: string; rotulo: string | null }[];
}
/** GET /rotinas/[id]/disparos */
export interface DisparoDaRotina {
  id: string;
  situacao: (typeof SITUACOES_DO_DISPARO)[number];
  /** Código da razão, sempre presente em `pulou`. */
  motivo: string | null;
  tarefa_id: string | null;
  quantidade: number;
  em: string;
}

// ── Propostas ────────────────────────────────────────────────────────────────

/** GET /propostas?situacao=&cursor= */
export const FILTROS_DE_PROPOSTA = ["pendentes", "decididas", "todas"] as const;
export type FiltroDeProposta = (typeof FILTROS_DE_PROPOSTA)[number];

/** De onde veio a linha. Sugestão da melhoria da IA ou do agente não nasce de tarefa nem vence. */
export const ORIGENS_DA_PROPOSTA = ["trabalhador", "melhoria_da_ia", "anotacao_do_agente"] as const;
export type OrigemDaProposta = (typeof ORIGENS_DA_PROPOSTA)[number];

export interface PropostaResumo {
  id: string;
  /** Ausente = `trabalhador`. */
  origem?: OrigemDaProposta;
  tarefa_id: string | null;
  operacao: ChaveDeOperacao;
  titulo: string | null;
  situacao: SituacaoDaProposta;
  reversivel: boolean;
  papel_para_aprovar: "manager" | "admin";
  /** Quem está vendo tem papel para decidir. */
  posso_decidir: boolean;
  /** Só na tarefa: a dúvida ainda está aberta, e segura a tarefa até alguém conferir. */
  sem_confirmacao?: number;
  itens_total: number;
  /** Quantos mudaram alguma coisa que ainda vale, ou podem ter mudado: em dúvida e pela metade também contam. */
  itens_com_efeito: number;
  /** Destes, os que ninguém sabe se estão no ar: a dúvida aberta e a que fechou sem resposta. */
  itens_sem_confirmacao: number;
  valida_ate: string | null;
  criada_em: string;
}
export interface EfeitoDaProposta {
  classe: ClasseDeEfeito;
  /** Código estável; a tela traduz. */
  descricao: string;
  /** Nome do que provoca: a regra, o retorno, o agente. Nunca texto de cliente. */
  origem?: string | null;
  /** Separa duas regras com o mesmo nome. */
  origem_id?: string;
  quantidade: number | null;
}
export type CampoDeProposta = string | number | boolean | null | CampoDeProposta[] | { [chave: string]: CampoDeProposta };
export interface ItemDaProposta {
  id: string;
  ordem: number;
  alvo_tipo: string;
  alvo_id: string | null;
  alvo_rotulo: string | null;
  acao: string;
  /** Código do campo → valor. `antes: null` = não existia. */
  antes: { [campo: string]: CampoDeProposta } | null;
  depois: { [campo: string]: CampoDeProposta } | null;
  /** Campos de `depois` que alguém pediu, mesmo que com o valor padrão. Dentro do funil novo, `etapas.<posição>.<campo>`. */
  pedidos?: string[];
  efeitos: EfeitoDaProposta[];
  situacao: SituacaoDoItem;
  /** O que ficou no sistema, para abrir. Só em item aplicado ou que ficou pela metade. `funil_id`: a etapa abre pelo funil dela. */
  feito?: { tipo: string; id: string; funil_id: string | null } | null;
  motivo: string | null;
  aplicado_em: string | null;
  /** Só em sequência de retorno: quando cada passo aconteceria para quem começasse agora. */
  no_tempo?: RetornoNoTempo | null;
  /** Só em melhoria da IA: a pergunta que não pode piorar e impede a entrada neste agente, e o teste onde ela é liberada. */
  segura?: {
    motivo: "ensaio_piorou_caso_protegido" | "ensaio_caso_protegido_sem_resposta" | "ensaio_caso_protegido_em_teste";
    ensaio_id: string;
  } | null;
}
/** Por que o motor recusaria o modelo. Recusado, o passo não sai e a sequência daquele cliente termina nele. */
export type RecusaDoModelo = "nao_existe" | "fora_do_numero" | "nao_liberado" | "pede_arquivo_ou_link" | "variavel_sem_origem" | "arquivo_recusado";
/** Como o modelo de um passo sai pelos números em `canais`. */
export interface SaidaDoModelo {
  canais: string[];
  texto: string;
  arquivos: ("imagem" | "video" | "audio" | "arquivo")[];
  recusa: RecusaDoModelo | null;
  /** Tem variável: sem o dado no cadastro do cliente, o passo também é recusado. */
  usa_cadastro: boolean;
}
export interface ModeloDoPasso {
  tipo: "pronto" | "aprovado";
  /** Uma por texto diferente. Vazio: nenhum número do lote usa o modelo deste passo. */
  saidas: SaidaDoModelo[];
}
export interface NumeroDeSaida {
  id: string;
  nome: string | null;
  telefone: string | null;
  conectado: boolean;
  /** Número oficial: o que não é modelo aprovado só sai até 24 horas depois da última mensagem do cliente. */
  so_modelo_apos_24h: boolean;
  /** Trocou de telefone ou caiu depois que a proposta foi preparada. */
  mudou: boolean;
}
/** O que o cliente vai receber de uma sequência, lido da versão gravada na proposta. */
export interface SequenciaDaProposta {
  fluxo_id: string;
  /** O desenho inteiro. Nulo ou ilegível: a tela diz que não dá para mostrar. */
  grafo: CampoDeProposta;
  /** Pelo id do passo. */
  modelos: { [no_id: string]: ModeloDoPasso };
  /** Só com `iguais` o texto dos modelos vem: nos outros, não dá para dizer que é o de quando a proposta foi preparada. */
  estado_dos_modelos: "iguais" | "mudaram" | "sem_registro";
  /** O que a empresa manda pôr na primeira mensagem que um cliente recebe dela. */
  apresentacao: string | null;
  numeros: NumeroDeSaida[];
}
/** GET /propostas/[id] */
export interface PropostaDetalhe extends PropostaResumo {
  tarefa_titulo: string | null;
  trabalhador: Referencia | null;
  justificativa: string | null;
  /** Reenviada tal e qual em `decidir`: prova o que a pessoa viu. */
  impressao: string;
  efeitos: EfeitoDaProposta[];
  itens: ItemDaProposta[];
  /** Nome de cada id que aparece em `antes` e `depois` (etapa, pessoa, funil, agente). */
  nomes?: { [id: string]: string };
  /** Só quando a proposta coloca clientes em uma sequência e o texto dela não foi apagado. */
  sequencia?: SequenciaDaProposta | null;
  custo_microdolares: number | null;
  ensaio_id: string | null;
  /** Como ficou o teste mais novo desta proposta. `por_pessoa` falso: um trabalhador pediu, e ele só informa. */
  ultimo_teste?: { situacao: (typeof SITUACOES_DO_ENSAIO)[number]; placar: PlacarDoEnsaio | null; por_pessoa: boolean } | null;
  teste_que_volta?: TesteQueVolta | null;
  /** Perguntas que não podem piorar e seguram a aprovação, e o teste em que a primeira aparece. */
  piorou?: PerguntasDoTeste | null;
  sem_resposta?: PerguntasDoTeste | null;
  /** Já pioraram antes e não seguram mais por isso. */
  ja_piorou?: PerguntasDoTeste | null;
  /** O teste em andamento que ainda vai comparar uma pergunta protegida deste agente. Segura a aprovação até terminar. */
  em_teste?: string | null;
  /** As conversas que provam o achado de origem. Sem `contato`: não está mais ao alcance e não pode ser testada. */
  conversas_do_achado?: { conversation_id: string | null; contato: string | null }[];
  achado_id: string | null;
  substitui_id: string | null;
  substituida_por: string | null;
  decisoes: { decisao: Decisao; autor: Referencia | null; por_mandato: boolean; comentario: string | null; itens_excluidos: number; em: string }[];
}
export interface PerguntasDoTeste {
  ensaio_id: string;
  perguntas: number;
}
export const decidirSchema = z.strictObject({
  impressao: z.string().min(16).max(128),
  decisao: z.enum(DECISOES),
  excluidos: z.array(z.uuid()).max(LIMITES.itensPorLote).default([]),
  comentario: z.string().trim().max(2000).optional(),
});
export type Decidir = z.input<typeof decidirSchema>;
/** `details` do 409 de aplicar, quando algo mudou entre a aprovação e a aplicação. */
export interface DiferencaDaProposta {
  /** `base`, `itens`, `efeitos`, `conteudo` ou o lugar do impedimento. */
  onde: string;
  codigo: string;
  antes: CampoDeProposta;
  depois: CampoDeProposta;
}
export interface PropostaParou {
  diferencas: DiferencaDaProposta[];
  /** `null` quando não deu para preparar outra. */
  nova_proposta_id: string | null;
}
/** Resposta de decidir, aplicar e reverter. */
export interface AndamentoDaProposta {
  id: string;
  situacao: SituacaoDaProposta;
  aplicados: number;
  pendentes: number;
  incertos: number;
}

// ── Análises ─────────────────────────────────────────────────────────────────

export interface MensagemDaProva {
  message_id: string | null;
  de: "cliente" | "ia" | "pessoa";
  texto: string | null;
  em: string;
  /** A mensagem que sustenta o achado; as outras são contexto. */
  sustenta: boolean;
}
export interface ProvaDoAchado {
  id: string;
  conversation_id: string;
  /** `null` = redigido ou fora do alcance de quem vê. */
  contato: string | null;
  em: string;
  mensagens: MensagemDaProva[];
}
export interface AchadoDaAnalise {
  id: string;
  categoria: CategoriaDeAchado;
  titulo: string | null;
  texto: string | null;
  situacao: SituacaoDoAchado;
  motivo_ignorado: string | null;
  /** Resposta da pessoa a "Isso confere?"; `null` = sem resposta. */
  confere: boolean | null;
  correcao: string | null;
  tarefa_id: string | null;
  /** A tarefa que uma pessoa da equipe recebeu por este achado. */
  tarefa_da_equipe_id?: string | null;
  /** A versão do agente que deu a resposta citada; nula quando o achado não cita fala da IA. */
  versao_do_agente: VersaoDoAgente | null;
  /** A correção que já pode ser testada nas conversas deste achado. */
  proposta_para_testar?: string | null;
  /** Só no achado que está, ou já esteve, em monitoramento. */
  monitoramento?: MonitoramentoDoAchado | null;
  /** Este achado traz de volta os que a pessoa pediu para monitorar: as análises em que foram apontados. */
  analises_anteriores?: string[];
  provas: ProvaDoAchado[];
}
export interface MonitoramentoDoAchado {
  /** A análise mais nova que o procurou. `conversas`: em quantas ela leu mensagem nova. */
  ultima: { analise_id: string; em: string; apareceu: boolean; conversas: number } | null;
  /** Há rotina ligada que pode ler estas conversas. Sem ela, ninguém procura até alguém pedir outra análise. */
  tem_rotina: boolean;
}
/** GET /analises/[id] */
export interface AnaliseDetalhe {
  id: string;
  tarefa_id: string;
  titulo: string | null;
  trabalhador: Referencia | null;
  modo: ModoDeLeitura | null;
  de: string | null;
  ate: string | null;
  fuso: string;
  resumo: string | null;
  cobertura: Cobertura;
  metricas: RetratoDeMetrica[];
  achados: AchadoDaAnalise[];
  criada_em: string;
}
/** GET /analises/[id]/conversas?situacao=&cursor= */
export interface ConversaDaAnalise {
  conversation_id: string;
  contato: string | null;
  situacao: SituacaoDaLeitura;
  mensagens_lidas: number;
  anexos_nao_lidos: number;
  motivo_fora: string | null;
}
export const ACOES_DO_ACHADO = ["confere", "preparar_correcao", "criar_tarefa", "monitorar", "ignorar", "resolver"] as const;
export type AcaoDoAchado = (typeof ACOES_DO_ACHADO)[number];
export const acaoDoAchadoSchema = z
  .strictObject({
    acao: z.enum(ACOES_DO_ACHADO),
    /** Só em `confere`. */
    confere: z.boolean().optional(),
    /** Correção quando não confere; motivo ao ignorar. */
    texto: z.string().trim().min(3).max(1000).optional(),
    /** Só em `criar_tarefa`, e um ou outro. Sem nenhum, a equipe de trabalhadores decide. */
    trabalhador_id: z.uuid().optional(),
    /** Pessoa da equipe: vira uma tarefa comum. Observação não vai junto: ela não sairia com o texto do cliente. */
    responsavel_id: z.uuid().optional(),
  })
  .refine((v) => v.acao === "criar_tarefa" || !(v.trabalhador_id || v.responsavel_id), { path: ["trabalhador_id"] })
  .refine((v) => !v.responsavel_id || !(v.trabalhador_id || v.texto), { path: ["responsavel_id"] })
  .refine((v) => (v.acao === "confere") === (v.confere !== undefined), { path: ["confere"] })
  .refine((v) => (v.acao !== "ignorar" && v.confere !== false) || v.texto !== undefined, { path: ["texto"] });
export type PedidoSobreAchado = z.infer<typeof acaoDoAchadoSchema>;
export interface AchadoMudou {
  id: string;
  situacao: SituacaoDoAchado;
  /** Tarefa criada pela ação, quando houver. */
  tarefa_id: string | null;
  tarefa_da_equipe_id?: string;
}

// ── Ensaios ──────────────────────────────────────────────────────────────────

/** Quantas perguntas escritas cabem num teste. O resto vem das conversas do agente. */
export const PERGUNTAS_POR_ENSAIO = 6;
const falaDoCaso = z.string().trim().min(1).max(2000);
/** Pergunta escrita por uma pessoa ou por um trabalhador, com o que se espera da resposta. */
export const casoEscritoSchema = z.strictObject({
  pergunta: z.string().trim().min(3).max(2000),
  /** O que foi dito antes, do mais antigo para o mais novo. */
  historico: z.array(z.strictObject({ direction: z.enum(["inbound", "outbound"]), body: falaDoCaso })).max(6).optional(),
  esperado: falaDoCaso.optional(),
  /** Se a versão nova piorar esta ou não responder, nenhuma mudança neste agente é aprovada até uma pessoa testar de novo ou um administrador liberar. */
  nao_pode_piorar: z.boolean().optional(),
});
export type CasoEscrito = z.infer<typeof casoEscritoSchema>;
export const criarEnsaioSchema = z
  .strictObject({
    proposta_id: z.uuid().optional(),
    agent_id: z.uuid().optional(),
    versao_candidata_id: z.uuid().optional(),
    casos: z.array(casoEscritoSchema).max(PERGUNTAS_POR_ENSAIO).optional(),
    /** Testa só esta conversa, uma das que provam o achado de onde a proposta nasceu. */
    conversa_id: z.uuid().optional(),
  })
  .refine((v) => v.proposta_id !== undefined || (v.agent_id !== undefined && v.versao_candidata_id !== undefined))
  .refine((v) => v.conversa_id === undefined || v.proposta_id !== undefined, { path: ["conversa_id"] });
export type CriarEnsaio = z.infer<typeof criarEnsaioSchema>;
/** POST /ensaios/[id]/liberar → Criado (o caso). */
export const liberarCasoSchema = z.strictObject({ caso_id: z.uuid(), motivo: z.string().trim().min(3).max(1000) });
export type LiberarCaso = z.infer<typeof liberarCasoSchema>;
export interface PlacarDoEnsaio {
  casos: number;
  melhor: number;
  igual: number;
  pior: number;
  sem_veredito: number;
}
/** GET /ensaios */
export interface EnsaioResumo {
  id: string;
  agente: Referencia;
  tarefa_id: string | null;
  proposta_id: string | null;
  situacao: (typeof SITUACOES_DO_ENSAIO)[number];
  placar: PlacarDoEnsaio | null;
  custo_microdolares: number | null;
  criado_em: string;
}
export interface RespostaDoEnsaio {
  texto: string | null;
  /** Respondeu, e o texto foi apagado com os dados do cliente. */
  apagada?: true;
  /** O que ela teria feito. Nada aconteceu de verdade. */
  acoes: string[];
}
export interface CasoDoEnsaio {
  id: string;
  ordem: number;
  /** Caso guardado: não foi visto por quem preparou a mudança. */
  reservado: boolean;
  pergunta: string | null;
  esperado: string | null;
  atual: RespostaDoEnsaio | null;
  candidata: RespostaDoEnsaio | null;
  /** `resultado` nulo com motivo: por que a comparação não foi feita. */
  veredito: { resultado: "melhor" | "igual" | "pior" | null; motivo: string | null } | null;
  /** Quem comparou as duas: uma IA que leu as respostas, ou uma regra fixa do sistema. Nulo quando ninguém comparou. */
  julgado_por: "ia" | "regra" | null;
  /** Veio de uma conversa que prova o achado. */
  do_achado: boolean;
  /** O texto saiu junto com os dados do cliente. */
  apagado: boolean;
  nao_pode_piorar: boolean;
  /** Não podia piorar, piorou ou ficou sem comparação, e ninguém liberou: segura as mudanças deste agente. */
  impede: boolean;
  liberado: { por: string | null; em: string; motivo: string | null } | null;
}
/** Por que uma conversa que prova o achado não entrou no teste. */
export const MOTIVOS_FORA_DO_ENSAIO = ["saiu_do_alcance", "sem_pergunta", "nao_coube"] as const;
export type MotivoForaDoEnsaio = (typeof MOTIVOS_FORA_DO_ENSAIO)[number];
/** GET /ensaios/[id] */
export interface EnsaioDetalhe extends EnsaioResumo {
  casos: CasoDoEnsaio[];
  achado_fora: MotivoForaDoEnsaio[];
  /** Quantas perguntas protegidas de testes anteriores não couberam neste. */
  protegidas_fora?: number;
}

// ── Resultados ───────────────────────────────────────────────────────────────

/** GET /avaliacoes?tarefa_id=&cursor= */
export interface AvaliacaoDoResultado {
  id: string;
  tarefa_id: string;
  tarefa_titulo: string | null;
  proposta_id: string | null;
  indicador: ChaveDeMetrica;
  situacao: (typeof SITUACOES_DA_AVALIACAO)[number];
  grupo_total: number;
  janela_inicio: string;
  medir_em: string;
  referencia: RetratoDeMetrica | null;
  resultado: RetratoDeMetrica | null;
  grau: (typeof GRAUS_DE_EVIDENCIA)[number] | null;
  /** `null` em medida: sem comparação, ou sem como separar do acaso, o sistema não recomenda. */
  recomendacao: (typeof RECOMENDACOES)[number] | null;
  ressalvas: string[];
}
