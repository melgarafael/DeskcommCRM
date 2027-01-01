/**
 * TAREFA — o lembrete de trabalho interno com prazo.
 *
 * Extraído do PR #418 (@clinicacentrodosorrisosc-code). O que muda em relação
 * ao original é o VOCABULÁRIO: lá a lista misturava tarefas com "agendamentos"
 * lidos de `custom_fields.agendamento_*` do lead, e trazia palavras de clínica
 * (consulta, procedimento, compareceu/faltou) direto no código. Aqui só existe
 * tarefa; compromisso com cliente é a Agenda (`lib/agenda/tipos.ts`), que já
 * tem tabela, horário, local e confirmação.
 *
 * ─── Por que este módulo NÃO tem rótulo em português ────────────────────────
 *
 * Rótulo é interface, e interface passa por `t()` — senão quem escolhe espanhol
 * lê "Concluída" no meio da tela. Aqui ficam os CÓDIGOS e a lógica pura de
 * prazo; a tela decide como cada código se chama. É também o que permite testar
 * a regra de atraso sem montar componente nenhum.
 *
 * ⚠️ A FORMA das duas listas abaixo é requisito de instrumento, não estilo: o
 * extrator de `tests/invariants/vocabulario-banco-x-typescript.test.ts` lê
 * `const X = [...] as const` e compara com o CHECK da migration 0210. Trocar
 * por um `Record` de objetos deixaria o par cego.
 */

import type { SetorDaTarefa } from "./setor-da-tarefa";

/** Onde o aviso de tarefa leva: quem recebe é sempre o responsável. */
export const HREF_MINHAS_TAREFAS = "/app/tasks?assigned_to=me";

export const PRIORIDADES_DA_TAREFA = ["low", "medium", "high", "urgent"] as const;
export type PrioridadeDaTarefa = (typeof PRIORIDADES_DA_TAREFA)[number];

/**
 * O TIPO da tarefa: a ação que ela pede. Opcional — nulo é "sem tipo", como
 * toda tarefa criada antes da coluna existir. O título continua livre.
 */
export const TIPOS_DA_TAREFA = ["call", "meeting", "visit", "email", "whatsapp", "proposal", "other"] as const;
export type TipoDaTarefa = (typeof TIPOS_DA_TAREFA)[number];

export const SITUACOES_DA_TAREFA = ["pending", "in_progress", "done", "cancelled"] as const;
export type SituacaoDaTarefa = (typeof SITUACOES_DA_TAREFA)[number];

/**
 * As situações em que a tarefa ainda PEDE AÇÃO — o que `?aberto=true` significa
 * na rota e o que o contador do menu conta.
 *
 * Existe como constante, e não como literal em cada lugar, porque são dois
 * consumidores com a mesma pergunta: `app/api/v1/tasks/route.ts` (o filtro) e
 * `components/shell/ContadorDeTarefas.tsx` (o número). Duas listas iguais
 * separadas divergem na primeira mudança de vocabulário — e a divergência aqui
 * seria muda: o menu contaria uma coisa e a tela mostraria outra.
 */
export const SITUACOES_ABERTAS_DA_TAREFA = ["pending", "in_progress"] as const;

const ABERTAS = new Set<string>(SITUACOES_ABERTAS_DA_TAREFA);

/** A MESMA régua de `SITUACOES_ABERTAS_DA_TAREFA`, para quem tem um status na mão. */
export function tarefaEstaAberta(status: SituacaoDaTarefa): boolean {
  return ABERTAS.has(status);
}

/** O negócio a que a tarefa está presa, como a lista o mostra. */
export interface NegocioDaTarefa {
  id: string;
  title: string;
  /** O contato do card: é por ele que o setor do NEGÓCIO é achado (#4883). */
  contact_id?: string | null;
}

/**
 * De quanto em quanto tempo a série volta (#4595).
 *
 * O `tipo` é GRAVADO, não inferido: "diária" e "semanal em todos os sete dias"
 * produzem o mesmo conjunto de datas hoje, e sem o tipo guardado a tela de
 * edição não saberia qual das duas mostrar — a pessoa abriria uma diária e
 * encontraria os sete dias marcados. Sem ambiguidade aqui é o que permite
 * trocar de diária para semanal sem apagar e recriar a série.
 */
export const PERIODICIDADES_DA_SERIE = ["diaria", "semanal", "mensal"] as const;
export type PeriodicidadeDaSerie = (typeof PERIODICIDADES_DA_SERIE)[number];

/**
 * A REGRA da tarefa que se repete (#4595) — o que `crm_tasks.recurrence` guarda.
 *
 * `dias` é dia da semana LOCAL da organização, domingo = 0 (a régua de
 * `diaDaSemanaLocal` e do `dow` da jornada) e só vale para `semanal`;
 * `dia_do_mes` (1–31) só vale para `mensal`; `hora` é hora de PAREDE da
 * organização, 0–23, e vale para os três. Nada de instante aqui: quem vira
 * instante é `proximaOcorrencia` (`lib/tarefas/recorrencia.ts`), com o fuso da
 * organização.
 *
 * Os campos que o tipo não usa ficam VAZIOS (`dias: []`, `dia_do_mes: null`) em
 * vez de herdarem um valor qualquer: regra gravada com dia de semana numa série
 * mensal faria a próxima ocorrência depender de qual dos dois o leitor olhasse.
 *
 * `ativa` é o interruptor da SÉRIE: desligada, ela para de gerar e não apaga o
 * que já nasceu — as ocorrências passadas continuam sendo história.
 */
export interface RegraDeRecorrencia {
  tipo: PeriodicidadeDaSerie;
  dias: number[];
  dia_do_mes: number | null;
  hora: number;
  ativa: boolean;
}

/**
 * A periodicidade de uma regra COMO ELA CHEGA DO BANCO. A série gravada antes de
 * `tipo` existir (1.114 a 1.116: `{"dias":[1],"hora":9,"ativa":true}`) não tem
 * o campo, e sempre foi semanal. A API devolve `recurrence` cru, então a TELA
 * precisa do mesmo critério de `normalizarRegra` (servidor). Ela não importa
 * `lib/tarefas/recorrencia.ts`, porque esse módulo puxa banco e logger.
 */
export function periodicidadeDaRegra(
  regra: Pick<RegraDeRecorrencia, "ativa"> & { tipo?: PeriodicidadeDaSerie },
): PeriodicidadeDaSerie {
  return regra.tipo ?? "semanal";
}

/** Uma linha de `crm_tasks`, como a API a devolve. */
export interface Tarefa {
  id: string;
  organization_id: string;
  title: string;
  description: string | null;
  /** ISO-8601 com offset. Nula = sem prazo — ver o cabeçalho da migration 0210. */
  due_date: string | null;
  priority: PrioridadeDaTarefa;
  status: SituacaoDaTarefa;
  task_type?: TipoDaTarefa | null;
  lead_id: string | null;
  contact_id: string | null;
  /**
   * A demanda de atendimento que originou o combinado (#2818). Nula = tarefa
   * avulsa ou presa só a negócio/contato. É o vínculo que faz a tarefa criada de
   * dentro do inbox voltar para a tela de quem precisa cumpri-la.
   */
  demanda_id: string | null;
  assigned_to: string | null;
  created_by: string | null;
  /**
   * A regra da SÉRIE (#4595). Nula = tarefa avulsa ou ocorrência já gerada —
   * quem repete é a linha que carrega a regra, não cada ocorrência.
   */
  recurrence: RegraDeRecorrencia | null;
  /**
   * A SÉRIE de que esta linha é ocorrência (#4595). Nulo na própria série e na
   * tarefa avulsa; preenchido na próxima que nasceu ao concluir. É o que a
   * lista lê para mostrar "faz parte de uma rotina" sem repetir a regra em cada
   * linha da série.
   */
  recurrence_source_id?: string | null;
  created_at: string;
  updated_at: string;
  /**
   * Derivado (não é coluna): o negócio de `lead_id`, embutido pela rota para a
   * lista de Tarefas dizer DE QUEM é a tarefa sem uma consulta por linha. Nulo
   * quando a tarefa é avulsa — ou quando o negócio não está mais visível.
   */
  lead?: NegocioDaTarefa | null;
  /**
   * DERIVADO (#4883): o setor que o SELO mostra, e de onde ele veio — conversa,
   * negócio ou (fallback, declarado) responsável. Anexado pela rota quando a
   * tela pede `?com_setor=true`; a tela não recalcula, só desenha. Ver
   * `lib/tarefas/setor-da-tarefa.ts`.
   */
  setor?: SetorDaTarefa | null;
  /**
   * DERIVADO: a missão dos Trabalhadores de IA que criou a tarefa. Só vem para quem pode abri-la, quando a tela pede
   * `?com_missao=true`.
   */
  missao_id?: string;
}

export interface NovaTarefa {
  title: string;
  description?: string | null;
  due_date?: string | null;
  priority?: PrioridadeDaTarefa;
  status?: SituacaoDaTarefa;
  task_type?: TipoDaTarefa | null;
  lead_id?: string | null;
  contact_id?: string | null;
  /** A demanda do atendimento a que a tarefa fica presa (#2818). */
  demanda_id?: string | null;
  assigned_to?: string | null;
  /**
   * A regra da série (#4595). Presente = a tarefa criada é a SÉRIE e passa a
   * gerar ocorrências; `null` (ou ausente) = tarefa avulsa, como hoje.
   */
  recurrence?: RegraDeRecorrencia | null;
}

export type EdicaoDaTarefa = Partial<NovaTarefa>;

/** Encerrada de qualquer das duas formas: feita ou desistida. */
export function estaEncerrada(tarefa: Pick<Tarefa, "status">): boolean {
  return tarefa.status === "done" || tarefa.status === "cancelled";
}

/**
 * O que a caixa da lista deve gravar quando alguém pede para concluir ou
 * reabrir (#2549).
 *
 * A TELA decide "encerrada" com `estaEncerrada` — vale para `done` **e**
 * `cancelled`, e por isso a tarefa cancelada mostra caixa marcada com o rótulo
 * "Reabrir a tarefa". O hook antigo decidia olhando só `done`; no `cancelled`
 * a condição era falsa e o clique gravava `done`, ou seja, a tarefa cancelada
 * era reaberta para CONCLUÍDA e a rota de edição registrava "Tarefa concluída"
 * na linha do tempo de um trabalho que ninguém fez.
 *
 * Aqui a decisão fica numa função pura ao lado de `estaEncerrada`, para que a
 * tela e o cliente partilhem a MESMA regra e para que o teste prenda o caso
 * sem montar hook, provider nem fetch: encerrada (`done` **ou** `cancelled`)
 * volta para `pending`; o que ainda pede ação vira `done`.
 */
export function proximoEstadoAoAlternar(atual: SituacaoDaTarefa): SituacaoDaTarefa {
  return estaEncerrada({ status: atual }) ? "pending" : "done";
}

/**
 * Atrasada = tem prazo, o prazo passou, e ninguém a encerrou.
 *
 * `agora` é parâmetro para o teste poder fixar o relógio. Sem isso, um caso de
 * "vence hoje às 23h" fica verde de manhã e vermelho à noite — e um teste que
 * depende da hora em que a suíte roda não vigia nada.
 */
export function estaAtrasada(
  tarefa: Pick<Tarefa, "due_date" | "status">,
  agora: Date = new Date(),
): boolean {
  if (!tarefa.due_date) return false;
  if (estaEncerrada(tarefa)) return false;
  return new Date(tarefa.due_date).getTime() < agora.getTime();
}

export type UrgenciaDoPrazo = "normal" | "atencao_48h" | "vence_hoje" | "atrasada";

export interface ConfiguracaoDiasTrabalho {
  /**
   * Dias da semana em que a empresa trabalha (0=Domingo, 1=Segunda, ..., 6=Sábado).
   * Padrão: [1, 2, 3, 4, 5] (Segunda a Sexta).
   */
  diasUteis?: readonly number[];
}

export const DIAS_UTEIS_PADRAO: readonly number[] = [1, 2, 3, 4, 5];

/**
 * Calcula a diferença em horas úteis entre dois instantes,
 * desconsiderando dias não úteis (ex: sábados e domingos quando não trabalhados).
 */
export function calcularHorasUteisEntre(
  inicio: Date,
  fim: Date,
  diasUteis: readonly number[] = DIAS_UTEIS_PADRAO,
): number {
  if (fim.getTime() <= inicio.getTime()) {
    return (fim.getTime() - inicio.getTime()) / (1000 * 60 * 60);
  }

  // Acima de 14 dias corridos, garantidamente há mais de 48h úteis
  const diffBrutaHoras = (fim.getTime() - inicio.getTime()) / (1000 * 60 * 60);
  if (diffBrutaHoras > 14 * 24) {
    return diffBrutaHoras;
  }

  const setDias = new Set(diasUteis);
  const msPorHora = 1000 * 60 * 60;
  let totalHoras = 0;

  let cursor = new Date(inicio.getTime());
  while (cursor.getTime() < fim.getTime()) {
    const proximaHora = new Date(cursor.getTime() + msPorHora);
    const limiteHora = proximaHora.getTime() > fim.getTime() ? fim : proximaHora;
    const duracaoHoras = (limiteHora.getTime() - cursor.getTime()) / msPorHora;

    if (setDias.has(cursor.getDay())) {
      totalHoras += duracaoHoras;
    }

    cursor = limiteHora;
  }

  return totalHoras;
}

/**
 * Classifica a urgência do prazo de uma tarefa com base nas horas úteis restantes:
 * - "atrasada": prazo já estourou
 * - "vence_hoje": vence em até 24h úteis (prioridade máxima do dia)
 * - "atencao_48h": vence em até 48h úteis (alerta preventivo de 2 dias)
 * - "normal": mais de 48h úteis ou sem prazo
 */
export function calcularUrgenciaDoPrazo(
  tarefa: Pick<Tarefa, "due_date" | "status">,
  agora: Date = new Date(),
  config?: ConfiguracaoDiasTrabalho,
): UrgenciaDoPrazo {
  if (!tarefa.due_date || estaEncerrada(tarefa)) return "normal";

  const prazo = new Date(tarefa.due_date);
  if (prazo.getTime() < agora.getTime()) {
    return "atrasada";
  }

  const dias = config?.diasUteis ?? DIAS_UTEIS_PADRAO;
  const horasRestantes = calcularHorasUteisEntre(agora, prazo, dias);

  if (horasRestantes <= 24) return "vence_hoje";
  if (horasRestantes <= 48) return "atencao_48h";
  return "normal";
}

/** O que o selo do card conta: o que ainda pede ação, e quanto disso já venceu. */
export interface ResumoDasTarefas {
  abertas: number;
  atrasadas: number;
}

/**
 * Conta as tarefas que ainda pedem ação e as que já passaram do prazo.
 *
 * A MESMA régua da lista (`estaEncerrada` e `estaAtrasada`), e não uma segunda:
 * o selo do card e a faixa "Atrasadas" do dossiê olham a mesma tarefa, e se as
 * duas contassem de jeitos diferentes o card diria "1 atrasada" sobre um
 * negócio cuja lista não mostra nenhuma.
 */
export function resumoDasTarefas(
  tarefas: readonly Pick<Tarefa, "due_date" | "status">[],
  agora: Date = new Date(),
): ResumoDasTarefas {
  let abertas = 0;
  let atrasadas = 0;
  for (const tarefa of tarefas) {
    if (estaEncerrada(tarefa)) continue;
    abertas += 1;
    if (estaAtrasada(tarefa, agora)) atrasadas += 1;
  }
  return { abertas, atrasadas };
}

/**
 * As faixas da lista, na ordem em que a tela as mostra.
 *
 * "Atrasada" vem primeiro porque é a única que pede ação AGORA. "Encerrada"
 * vem por último e não some: quem acabou de marcar como feita precisa ver para
 * onde a linha foi, senão a tarefa parece ter sido apagada.
 */
export const FAIXAS_DE_PRAZO = [
  "atrasada",
  "hoje",
  "esta_semana",
  "mais_tarde",
  "sem_prazo",
  "encerrada",
] as const;
export type FaixaDePrazo = (typeof FAIXAS_DE_PRAZO)[number];

const UM_DIA_MS = 86_400_000;

export function faixaDePrazo(
  tarefa: Pick<Tarefa, "due_date" | "status">,
  agora: Date = new Date(),
): FaixaDePrazo {
  if (estaEncerrada(tarefa)) return "encerrada";
  if (!tarefa.due_date) return "sem_prazo";

  const inicioDeHoje = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate()).getTime();
  const inicioDeAmanha = inicioDeHoje + UM_DIA_MS;
  const fimDaSemana = inicioDeHoje + 7 * UM_DIA_MS;
  const prazo = new Date(tarefa.due_date).getTime();

  if (prazo < inicioDeHoje) return "atrasada";
  if (prazo < inicioDeAmanha) return "hoje";
  if (prazo < fimDaSemana) return "esta_semana";
  return "mais_tarde";
}

/**
 * Agrupa para a lista, preservando a ordem de `FAIXAS_DE_PRAZO` e devolvendo
 * só as faixas que têm alguma linha — cabeçalho de grupo vazio é ruído.
 */
export function agrupaPorPrazo<T extends Pick<Tarefa, "due_date" | "status">>(
  tarefas: readonly T[],
  agora: Date = new Date(),
): Array<{ faixa: FaixaDePrazo; tarefas: T[] }> {
  const porFaixa = new Map<FaixaDePrazo, T[]>();
  for (const tarefa of tarefas) {
    const faixa = faixaDePrazo(tarefa, agora);
    const atual = porFaixa.get(faixa);
    if (atual) atual.push(tarefa);
    else porFaixa.set(faixa, [tarefa]);
  }
  return FAIXAS_DE_PRAZO.flatMap((faixa) => {
    const linhas = porFaixa.get(faixa);
    return linhas?.length ? [{ faixa, tarefas: linhas }] : [];
  });
}

/**
 * `YYYY-MM-DD` do prazo no fuso de quem olha, para casar com a célula do
 * calendário.
 *
 * ⚠️ NÃO é `due_date.slice(0, 10)`, que era o que o original fazia. Aquele
 * recorte lê o dia em UTC: uma tarefa marcada para 31/12 às 21h em Brasília
 * (`2026-12-31T21:00-03:00`) tem `2027-01-01` no ISO em UTC e cairia no mês
 * seguinte do calendário — a pessoa marca dezembro e a tarefa some para janeiro.
 */
export function diaLocalDoPrazo(iso: string): string {
  const d = new Date(iso);
  const mes = String(d.getMonth() + 1).padStart(2, "0");
  const dia = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mes}-${dia}`;
}
