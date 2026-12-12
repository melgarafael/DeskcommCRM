/**
 * Agrupamento da Central por NEGÓCIO (issue #5351).
 *
 * O dedupe de `insertInboxItem` (`lib/agent-engine/db/repository.ts`) impede
 * repetir o mesmo TIPO de aviso enquanto ele está aberto, mas não junta tipos
 * diferentes do mesmo negócio: um cliente parado nasce como aviso de etapa,
 * tarefa de lead parado, tarefa de follow-up e alerta de esperando resposta —
 * quatro linhas para o mesmo cliente, e o aviso que pede decisão se perde no
 * meio delas.
 *
 * Aqui a lista é só REORGANIZADA para leitura: cada linha continua sendo uma
 * linha de `agent_inbox_items`, com o seu `id`, o seu título e o seu corpo. O
 * grupo carrega as origens inteiras (`origens`) para que a tela possa abri-lo e
 * tratar um item por vez — agrupar NÃO é descartar, e resolver um item do grupo
 * não resolve os outros.
 *
 * A chave é o NEGÓCIO (`crm_leads.id`), e ele vem de `negocio_id` — a rota
 * traduz tarefa → `crm_tasks.lead_id` e conversa → contato → negócio em
 * `lib/ai/inbox-negocio.ts`, porque essa tradução precisa do banco. O aviso de
 * etapa, que já nasce com `ref_kind = 'lead'`, continua valendo pela própria
 * referência (`ref_id`) quando o campo não vier — é o caso dos itens antigos e
 * dos testes. Aviso sem negócio (`ref_id` nulo, caso, conexão, cobrança) fica
 * SOLTO: juntá-lo por aproximação esconderia avisos de donos diferentes.
 */

export interface AvisoDaCentral {
  id: string;
  kind: string;
  severity: "critical" | "warn" | "info";
  title: string;
  created_at: string;
  ref_kind: string | null;
  ref_id: string | null;
  /** Negócio do aviso, resolvido no servidor (tarefa e conversa incluídas). */
  negocio_id?: string | null;
}

export interface GrupoDeAvisos<T extends AvisoDaCentral = AvisoDaCentral> {
  /** Negócio que reúne as origens (`crm_leads.id`, resolvido em `inbox-negocio`). */
  lead_id: string;
  /** Quantas origens o grupo guarda; é o número que a tela mostra. */
  total: number;
  /** Todas as origens, inteiras: abrir o grupo devolve cada uma tratável. */
  origens: T[];
}

/** Item da Central: um aviso solto ou o representante de um grupo. */
export type ItemDaCentral<T extends AvisoDaCentral = AvisoDaCentral> = T & {
  grupo?: GrupoDeAvisos<T>;
};

const PESO_DA_GRAVIDADE = { critical: 3, warn: 2, info: 1 } as const;

/**
 * O aviso que REPRESENTA o grupo: o mais grave e, entre iguais, o mais novo.
 *
 * Genérico porque o representante sai da MESMA lista das origens: devolver
 * `AvisoDaCentral` cortaria os campos que o chamador já tipou (o reduce de
 * `T[]` exige `T`), e o corte só aparece no typecheck do CI.
 */
function maisGrave<T extends AvisoDaCentral>(a: T, b: T): T {
  const peso = PESO_DA_GRAVIDADE[b.severity] - PESO_DA_GRAVIDADE[a.severity];
  if (peso !== 0) return peso > 0 ? b : a;
  return new Date(b.created_at).getTime() > new Date(a.created_at).getTime() ? b : a;
}

/**
 * O negócio do aviso: o resolvido no servidor (tarefa, conversa e contato
 * incluídos) ou, para o aviso que já nasce no negócio, a própria referência.
 */
function negocioDoAviso(aviso: AvisoDaCentral): string | null {
  if (aviso.negocio_id) return aviso.negocio_id;
  return aviso.ref_kind === "lead" && aviso.ref_id ? aviso.ref_id : null;
}

/**
 * Junta, na ordem em que a fila já vinha, os avisos do mesmo negócio — avisos
 * E tarefas, porque a tarefa do negócio chega aqui como aviso de `ref_kind =
 * 'task'`, com `negocio_id` já resolvido.
 *
 * A ordem de entrada é a da Central (mais graves primeiro). O grupo aparece na
 * posição da sua PRIMEIRA origem, com a gravidade da mais grave do grupo — um
 * crítico no meio de três `info` não pode herdar a gravidade do primeiro.
 */
export function agruparAvisosPorNegocio<T extends AvisoDaCentral>(avisos: T[]): ItemDaCentral<T>[] {
  const porNegocio = new Map<string, T[]>();
  for (const aviso of avisos) {
    const negocio = negocioDoAviso(aviso);
    if (!negocio) continue;
    const origens = porNegocio.get(negocio);
    if (origens) origens.push(aviso);
    else porNegocio.set(negocio, [aviso]);
  }

  const emitidos = new Set<string>();
  const itens: ItemDaCentral<T>[] = [];
  for (const aviso of avisos) {
    const negocio = negocioDoAviso(aviso);
    if (!negocio) {
      itens.push(aviso);
      continue;
    }
    if (emitidos.has(negocio)) continue;
    const origens = porNegocio.get(negocio) ?? [aviso];
    if (origens.length === 1) {
      // Um aviso só não é grupo: um grupo de um item é ruído, não informação.
      itens.push(aviso);
      continue;
    }
    emitidos.add(negocio);
    const representante = origens.reduce((a, b) => maisGrave(a, b));
    itens.push({
      ...representante,
      grupo: { lead_id: negocio, total: origens.length, origens },
    });
  }
  return itens;
}
