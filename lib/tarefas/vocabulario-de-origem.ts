/**
 * De onde uma `crm_tasks` nasceu — vocabulário ABERTO (sem CHECK no banco,
 * CLAUDE.md doutrina de Migrations). `null`/ausente = criada à mão.
 */
export type TaskSourceKind = "promised_proposal" | "promised_followup" | "followup";

export const TASK_SOURCE_LABELS: Record<TaskSourceKind, string> = {
  promised_proposal: "Promessa de proposta detectada pelo assistente",
  promised_followup: "Compromisso detectado pelo assistente",
  followup: "Criada por um fluxo de follow-up",
};

/**
 * A tarefa criada pelo nó `internal_task` de um fluxo de follow-up (#5345). O
 * vínculo com a execução e o nó mora em `followup_enrollment_id`/`followup_node_id`.
 */
export const ORIGEM_FLUXO_DE_FOLLOWUP: TaskSourceKind = "followup";

/**
 * A tarefa que uma missão dos Trabalhadores de IA criou para a equipe. O id da missão vai junto, porque `crm_tasks`
 * não tem outra coluna para ele. Quem mostra o vínculo confere antes se a pessoa pode abrir a missão.
 */
const PREFIXO_DA_MISSAO = "trabalhador:";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const origemDaMissao = (missaoId: string): string => `${PREFIXO_DA_MISSAO}${missaoId}`;
/** Nulo quando o que vem depois do prefixo não é um id: a lista consulta todas de uma vez, e um valor ruim derrubaria as outras. */
export const missaoDaOrigem = (origem: string | null): string | null => {
  const id = origem?.startsWith(PREFIXO_DA_MISSAO) ? origem.slice(PREFIXO_DA_MISSAO.length) : "";
  return UUID.test(id) ? id : null;
};

/**
 * A `origem` que `criarTarefaInterna` grava na auditoria e no ator da linha do tempo
 * quando a tarefa nasce do adiamento na prospecção ("agora não, me chama mês que vem",
 * `lib/prospecting/resposta-da-prospeccao.ts`). Constante: quem grava e quem procura
 * usam a mesma.
 */
export const ORIGEM_ADIAMENTO_DA_PROSPECCAO = "prospeccao:adiamento" as const;
