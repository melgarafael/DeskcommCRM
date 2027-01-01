import { z } from "zod";

/**
 * Vocabulário e formas do módulo Trabalhadores. Fonte única: o banco repete estas listas
 * nos CHECKs (vigiado por `tests/invariants/trabalhadores-vocabulario.test.ts`), e telas,
 * rotas, ferramentas e executor importam daqui. Sem import de servidor: a tela também usa.
 */

export const FUNCOES = ["coordenador", "analista", "treinador", "operador", "testador", "contribuidor"] as const;
export type Funcao = (typeof FUNCOES)[number];

/** 1 observa · 2 prepara · 3 executa com aprovação · 4 executa sozinho dentro do mandato. */
export const AUTONOMIAS = [1, 2, 3, 4] as const;
export type Autonomia = (typeof AUTONOMIAS)[number];

export const TIPOS_DE_TAREFA = ["investigar", "preparar", "executar", "testar", "contribuir"] as const;
export type TipoDeTarefa = (typeof TIPOS_DE_TAREFA)[number];

export const SITUACOES_DA_TAREFA = [
  "na_fila", // tem execução esperando a vez
  "em_execucao",
  "aguardando_resposta", // perguntou a uma pessoa
  "em_revisao", // há proposta esperando decisão
  "bloqueada", // depende de outra tarefa, ou de filhas
  "pausada",
  "acompanhando", // terminou o trabalho, falta medir o resultado
  "concluida",
  "falhou",
  "cancelada",
] as const;
export type SituacaoDaTarefa = (typeof SITUACOES_DA_TAREFA)[number];
export const TAREFA_ENCERRADA: readonly SituacaoDaTarefa[] = ["concluida", "falhou", "cancelada"];

export const SITUACOES_DA_EXECUCAO = ["na_fila", "rodando", "parando", "concluida", "falhou", "cancelada"] as const;
export type SituacaoDaExecucao = (typeof SITUACOES_DA_EXECUCAO)[number];

/** Códigos fechados. Frase nunca entra aqui: poderia citar a conversa. */
export const MOTIVOS_DE_ENCERRAMENTO = [
  "fornecedor_fora", "executor_caiu", "sem_login", "login_vencido", "conta_trocada", "limite_do_plano", "sem_chave",
  "sem_saldo", "sem_permissao", "erro_do_programa", "prazo_esgotado", "sem_entrega", "esperou_demais",
  "autor_sem_acesso", "horario_perdido", "anterior_em_andamento", "limite_de_chamadas", "limite_de_verba",
  "limite_do_dia", "limite_do_mes", "atendimento_primeiro", "conta_de_outra_pessoa", "cancelada_pela_pessoa",
  "tarefa_mae_cancelada", "empresa_desligada", "dependencia_falhou",
  "texto_redigido", // a pessoa ligada à tarefa saiu, e o pedido foi apagado com ela
  "teto_de_acessos", // a empresa está no limite de acessos ativos; quem conclui é o servidor
  "limite_apagado", // o canal ou o funil a que a tarefa (ou a rotina) se limitava foi apagado
] as const;
export type MotivoDeEncerramento = (typeof MOTIVOS_DE_ENCERRAMENTO)[number];
/** Com a tarefa `na_fila`, `motivo` diz por que ela ainda não começou. Nulo: só espera a vez. */
export const MOTIVOS_DE_ESPERA = [
  "limite_do_dia", "limite_do_mes", "atendimento_primeiro", "conta_de_outra_pessoa",
] as const satisfies readonly MotivoDeEncerramento[];
/** Só estes o executor pode informar; o resto é o servidor quem conclui. */
export const MOTIVOS_DO_EXECUTOR = [
  "fornecedor_fora", "executor_caiu", "sem_login", "login_vencido", "conta_trocada", "limite_do_plano", "sem_chave",
  "sem_saldo", "sem_permissao", "erro_do_programa",
] as const satisfies readonly MotivoDeEncerramento[];
/** Por que foi `erro_do_programa`. Quem diz é o executor, e a lista é a mesma do porteiro (`CAUSAS`, em porteiro.py). */
export const CAUSAS_DA_FALHA = [
  "programa_nao_abriu", "faltou_memoria", "fechou_sozinho", "maximo_de_voltas", "recurso_bloqueado", "erro_declarado",
] as const;
export type CausaDaFalha = (typeof CAUSAS_DA_FALHA)[number];
/** Passageiros: ganham uma segunda tentativa. */
export const MOTIVOS_QUE_REPETEM: readonly MotivoDeEncerramento[] = ["fornecedor_fora", "executor_caiu"];

export const PROGRAMAS = ["claude_code", "codex", "simulado"] as const;
export type Programa = (typeof PROGRAMAS)[number];
/** `conta`: login da própria pessoa no programa oficial. `chave`: chave de API da empresa. */
export const MODALIDADES = ["conta", "chave", "simulada"] as const;
export type Modalidade = (typeof MODALIDADES)[number];
export const SITUACOES_DA_CONTA = ["conectada", "desconectada", "vencida", "limite_atingido"] as const;
export type SituacaoDaConta = (typeof SITUACOES_DA_CONTA)[number];

export const PRIORIDADES = ["baixa", "normal", "alta", "urgente"] as const;
export type Prioridade = (typeof PRIORIDADES)[number];

export const MODOS_DE_LEITURA = ["rapida", "completa", "continua"] as const;
export type ModoDeLeitura = (typeof MODOS_DE_LEITURA)[number];

export const TIPOS_DE_VINCULO = [
  "conversa", "negocio", "contato", "agente", "versao_de_agente", "funil", "fluxo_de_retorno", "tipo_de_agendamento",
  "tarefa_humana", "relatorio_do_dia", "melhoria_da_ia",
] as const;
export type TipoDeVinculo = (typeof TIPOS_DE_VINCULO)[number];
/** Em que um item de proposta mexe. O banco confere cada tipo na tabela dele: tipo novo entra nos dois lugares. */
export const TIPOS_DE_ALVO = [...TIPOS_DE_VINCULO, "etapa", "jornada", "inscricao", "anotacao"] as const;
export type TipoDeAlvo = (typeof TIPOS_DE_ALVO)[number];

export const ORIGENS_DA_TAREFA = [
  "pessoa", "rotina", "trabalhador", "assistente", "relatorio_do_dia", "melhoria_da_ia", "achado", "api",
] as const;
export type OrigemDaTarefa = (typeof ORIGENS_DA_TAREFA)[number];

export const TIPOS_DE_COMENTARIO = ["comentario", "pergunta", "resposta", "pedido_de_ajuste"] as const;
export type TipoDeComentario = (typeof TIPOS_DE_COMENTARIO)[number];

export const TIPOS_DE_EVENTO = [
  "tarefa_criada", "tarefa_atribuida", "tarefa_delegada", "tarefa_bloqueada", "tarefa_liberada", "tarefa_pausada",
  "tarefa_retomada", "tarefa_cancelada", "tarefa_encerrada", "execucao_iniciada", "execucao_retomada",
  "execucao_encerrada", "ferramenta_chamada", "ferramenta_recusada", "lote_entregue", "lote_lido", "ponto_guardado",
  "metrica_consultada", "pergunta_feita", "resposta_dada", "comentario_feito", "entrega_criada", "proposta_criada",
  "proposta_decidida", "item_aplicado", "item_pulado", "item_recusado", "item_incerto", "item_revertido",
  "ensaio_iniciado", "ensaio_concluido", "avaliacao_agendada", "avaliacao_medida", "consumo_atualizado", "aviso",
] as const;
export type TipoDeEvento = (typeof TIPOS_DE_EVENTO)[number];

export const TIPOS_DE_ENTREGA = ["analise", "proposta", "ensaio", "avaliacao", "contribuicao", "texto"] as const;
export type TipoDeEntrega = (typeof TIPOS_DE_ENTREGA)[number];

export const CATEGORIAS_DE_ACHADO = [
  "pergunta_sem_resposta", "resposta_fora_do_ensinado", "cliente_esperando", "motivo_de_perda", "sem_proximo_passo",
  "transferencia_evitavel", "oportunidade", "resposta_ao_pedido",
] as const;
export type CategoriaDeAchado = (typeof CATEGORIAS_DE_ACHADO)[number];
export const SITUACOES_DO_ACHADO = ["novo", "em_correcao", "monitorando", "ignorado", "resolvido"] as const;
export type SituacaoDoAchado = (typeof SITUACOES_DO_ACHADO)[number];

export const OPERACOES = [
  "operacao.montar", "agente.criar", "agente.alterar", "agente.reverter", "funil.criar", "funil.etapas",
  "agenda.tipo", "agenda.jornada", "retorno.fluxo", "retorno.reverter", "negocios.mover", "negocios.tarefa",
  "negocios.inscrever", "memoria.anotar",
] as const;
export type ChaveDeOperacao = (typeof OPERACOES)[number];

export const SITUACOES_DA_PROPOSTA = [
  "em_revisao", "ajuste_pedido", "aprovada", "rejeitada", "vencida", "substituida", "aplicando", "aplicada",
  "aplicada_em_parte", "revertida",
] as const;
export type SituacaoDaProposta = (typeof SITUACOES_DA_PROPOSTA)[number];

export const SITUACOES_DO_ITEM = [
  "pendente", "excluido", "pulado", "aplicando", "aplicado", "recusado", "incerto", "revertendo", "revertido",
] as const;
export type SituacaoDoItem = (typeof SITUACOES_DO_ITEM)[number];

export const DECISOES = ["aprovar", "rejeitar", "pedir_ajuste"] as const;
export type Decisao = (typeof DECISOES)[number];

/** O que uma mudança provoca além dela mesma. `desconhecido` impede a aplicação. */
export const EFEITOS = [
  "fala_com_cliente", "saida_futura", "dispara_automacao", "muda_atendimento_da_ia", "so_no_rascunho", "gasta_credito", "aviso_interno",
  "sistema_externo", "desconhecido",
] as const;
export type ClasseDeEfeito = (typeof EFEITOS)[number];

export const EVENTOS_DE_ROTINA = [
  "negocio_parado", "cliente_aguardando", "resposta_fora_do_conhecimento", "aumento_de_transferencias",
  "queda_de_conversao", "versao_publicada", "orcamento_sem_resposta", "falta_na_agenda",
] as const;
export type EventoDeRotina = (typeof EVENTOS_DE_ROTINA)[number];
export const PERIODICIDADES = ["diaria", "semanal"] as const;

export const SITUACOES_DO_DISPARO = ["criou", "juntou", "pulou"] as const;

export const SITUACOES_DA_LEITURA = ["pendente", "entregue", "inteira", "parcial", "fora"] as const;
export type SituacaoDaLeitura = (typeof SITUACOES_DA_LEITURA)[number];

export const SITUACOES_DO_ENSAIO = ["na_fila", "rodando", "concluido", "falhou"] as const;
export const SITUACOES_DA_AVALIACAO = ["agendada", "medida", "sem_dado", "cancelada"] as const;
export const GRAUS_DE_EVIDENCIA = ["observado", "comparado", "insuficiente"] as const;
export const RECOMENDACOES = ["manter", "ajustar", "reverter", "esperar"] as const;

export const METRICAS = [
  "atendimentos", "passados_para_pessoa", "negocios_criados", "ganhos_no_periodo", "perdidos_no_periodo",
  "conversao_dos_criados", "taxa_de_fechamento", "espera_por_resposta_p90", "clientes_aguardando",
  "negocios_sem_proximo_passo", "faltas_na_agenda", "responderam_no_grupo", "agendaram_no_grupo",
  "descadastros_no_grupo",
] as const;
export type ChaveDeMetrica = (typeof METRICAS)[number];

/** Retrato calculado pelo servidor. `valor: null` é "não medido", nunca zero. */
export interface RetratoDeMetrica {
  id: string;
  metrica: ChaveDeMetrica;
  valor: number | null;
  numerador: number | null;
  denominador: number | null;
  /** Só em passagens: de quantas conversas diferentes elas vieram. Não é coluna do retrato; vai no JSON da avaliação. */
  conversas?: number | null;
  unidade: "contagem" | "proporcao" | "segundos";
  definicao: string;
  de: string;
  ate: string;
  fuso: string;
  calculado_em: string;
  ressalvas: string[];
}

export interface Cobertura {
  no_periodo: number;
  selecionadas: number;
  inteiras: number;
  parciais: number;
  nao_lidas: number;
  so_texto: boolean;
  /** `null`: não foi contado, e zero seria dizer que não havia. */
  anexos_nao_lidos: number | null;
  /** Leitura contínua: desde quando se procurou conversa. Pode ser antes do período da tarefa, que é o dos números. */
  procurou_desde?: string;
  /** O que chegou neste trecho só uma leitura completa alcança: a contínua ficou tempo demais sem rodar, ou outra leitura parou e voltou depois. */
  trecho_pulado?: { de: string; ate: string };
  /** Leitura contínua que parou e voltou: o que chegou neste trecho, a próxima da série lê. */
  fica_para_a_proxima?: { de: string; ate: string };
}

/** Mandato que a pessoa dá ao criar a tarefa: o servidor aprova sozinho só o que cabe inteiro nele. */
export const mandatoSchema = z.strictObject({
  operacoes: z.array(z.enum(["negocios.tarefa", "negocios.mover"])).min(1),
  max_itens: z.number().int().min(1).max(200),
  valido_ate: z.iso.datetime({ offset: true }),
  pipeline_id: z.uuid().optional(),
});
export type Mandato = z.infer<typeof mandatoSchema>;

export const LIMITES = {
  execucoesPorDia: { padrao: 6, min: 1, max: 24 },
  minutosPorExecucao: { padrao: 20, min: 5, max: 60 },
  chamadasPorExecucao: { padrao: 400, min: 20, max: 2000 },
  /** Em centésimos de dólar. Valem só para `chave`; em `conta` valem tempo, chamadas e execuções. */
  custoPorExecucao: { padrao: 100, min: 10, max: 2000 },
  custoPorMes: { padrao: 1000, min: 100, max: 100_000 },
  profundidade: 3,
  filhasPorTarefa: 12,
  itensPorLote: 200,
  validadeDaPropostaHoras: 72,
  conversasPorLote: 20,
  amostraRapida: 60,
} as const;

export const criarTarefaSchema = z.strictObject({
  titulo: z.string().trim().min(3).max(140),
  pedido: z.string().trim().min(3).max(8000),
  tipo: z.enum(TIPOS_DE_TAREFA),
  trabalhador_id: z.uuid().nullable().optional(), // nulo: a equipe decide (Coordenador)
  objetivo: z.string().trim().max(1000).optional(),
  criterio: z.string().trim().max(1000).optional(),
  prioridade: z.enum(PRIORIDADES).default("normal"),
  prazo_em: z.iso.datetime({ offset: true }).optional(),
  de: z.iso.date().optional(), // dias civis no fuso da empresa, os dois inclusivos
  ate: z.iso.date().optional(),
  modo_de_leitura: z.enum(MODOS_DE_LEITURA).optional(),
  canal_id: z.uuid().optional(),
  pipeline_id: z.uuid().optional(),
  autonomia: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  verba_centavos: z.number().int().min(0).max(100_000).optional(),
  ferramentas: z.array(z.string().max(80)).max(200).optional(),
  mandato: mandatoSchema.optional(),
  depende_de: z.array(z.uuid()).max(20).default([]),
  vinculos: z.array(z.strictObject({ tipo: z.enum(TIPOS_DE_VINCULO), alvo_id: z.uuid() })).max(50).default([]),
});
export type CriarTarefa = z.infer<typeof criarTarefaSchema>;

/** O que o executor recebe ao reivindicar. O token só abre a porta de ferramentas desta execução. */
export interface TrabalhoDoExecutor {
  protocolo: 1;
  execucao_id: string;
  posse_id: string;
  tentativa: number;
  prazo_em: string;
  programa: Programa;
  modalidade: Modalidade;
  modelo: string | null;
  token: string;
  instrucoes: string;
  pedido: string;
  ferramentas: string[];
  ponto: Record<string, unknown> | null;
  /** De quem é a conta ligada, quando já se sabe: o porteiro recusa a chamada feita por outra. */
  conta_resumo: string | null;
}

export const usoSchema = z.strictObject({
  entrada: z.number().int().min(0).default(0),
  entrada_em_cache: z.number().int().min(0).default(0),
  saida: z.number().int().min(0).default(0),
  custo_microdolares: z.number().int().min(0).nullable().default(null), // nulo = desconhecido, nunca zero
});
export type UsoDoExecutor = z.infer<typeof usoSchema>;

export const sinalSchema = z.strictObject({
  execucao_id: z.uuid(),
  posse_id: z.uuid(),
  uso: usoSchema.optional(),
});
export const encerrarSchema = z.strictObject({
  execucao_id: z.uuid(),
  posse_id: z.uuid(),
  motivo: z.enum(MOTIVOS_DO_EXECUTOR).nullable().default(null),
  // Fora da lista vira o motivo genérico: recusar o aviso inteiro prenderia a vaga da instalação.
  causa: z.enum(CAUSAS_DA_FALHA).nullable().default(null).catch(null),
  numero: z.number().int().min(0).max(999).nullable().default(null).catch(null),
  uso: usoSchema.optional(),
  /** Com `limite_do_plano`: quando o fornecedor disse que a conta volta. Ausente: ele não disse. */
  limite_ate: z.iso.datetime({ offset: true }).optional(),
});
export const estadoDoExecutorSchema = z.strictObject({
  programa: z.enum(PROGRAMAS),
  modalidade: z.enum(MODALIDADES),
  versao_do_programa: z.string().max(40).nullable(),
  versao_do_executor: z.string().max(40),
  saudavel: z.boolean(),
  conta: z.enum(SITUACOES_DA_CONTA).nullable(),
  conta_valida_ate: z.iso.datetime({ offset: true }).nullable(),
  /** Resumo com sal da conta conectada: compara, não identifica. */
  conta_resumo: z.string().regex(/^[a-f0-9]{16,64}$/).nullable(),
  /** Marca de cada entrada na conta: muda sempre que alguém entra, mesmo quando o programa não diz quem é. */
  conta_sessao: z.string().regex(/^[a-f0-9]{32}$/).nullable().default(null),
});
export type EstadoDoExecutor = z.infer<typeof estadoDoExecutorSchema>;
