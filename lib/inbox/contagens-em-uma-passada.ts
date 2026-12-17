/**
 * As contagens do Inbox numa passada só (#4325, causa 1).
 *
 * ─── O que existia ───────────────────────────────────────────────────────────
 * `GET /api/v1/conversations/counts` montava SEIS consultas `count: 'exact'`
 * sobre `conversations` — fila, automático, minhas, todas, fechadas,
 * arquivadas — e o PostgREST pagava seis varreduras por requisição. "Todas",
 * "Fechadas" e "Arquivadas" crescem com o histórico inteiro, e a rota roda a
 * cada 30 s em toda tela aberta (issue #4325).
 *
 * ─── O que este módulo faz ───────────────────────────────────────────────────
 * Chama `fn_inbox_contagens` (migration 9672) com os filtros que a rota JÁ
 * calculou e devolve os mesmos seis números, mais o pessoal e o mapa por fila.
 *
 * ─── O que ele NÃO faz ───────────────────────────────────────────────────────
 * Não reescreve régua nenhuma. Contatos pessoais, canais desativados, o
 * pré-filtro do comando e a lista de status viajam como PARÂMETRO, então o
 * número sai igual por construção: a função aplica os mesmos ids e as mesmas
 * listas que o caminho antigo aplicava. Uma segunda régua de "quem é pessoal"
 * em SQL divergiria da primeira no dia em que a primeira mudasse.
 *
 * O marcador (etiqueta) é o caso declarado de fora: `aplicarMarcadores` monta um
 * `or=` sobre duas caixas (`conversations.tags` e o campo calculado
 * `tags_do_contato`), e reescrever aquela árvore em SQL criaria a segunda régua
 * que o módulo do marcador existe para impedir. Com etiqueta escolhida a rota
 * segue pelo caminho antigo — e o mesmo número nos dois caminhos é provado por
 * teste.
 */
import { CONVERSATION_TERMINAL_STATUSES } from "@/lib/schemas";
import { STATUS_ENCERRADOS_LISTA, preFiltroDoComando } from "@/lib/inbox/comando-da-conversa";

/** Nome da função no banco: um lugar só, para o teste poder procurá-lo. */
export const FUNCAO_DAS_CONTAGENS = "fn_inbox_contagens";

/** Tudo o que a rota decidiu — a função aplica, não reinterpreta. */
export interface FiltrosDaPassada {
  organizacao: string;
  canal?: string | null;
  setor?: string | null;
  atendente?: string | null;
  soNaoLidas: boolean;
  /** Quem está olhando: decide "minhas" e quais pessoais contam. */
  usuario: string;
  /** Conversas com convite de pé (#2848) — "minhas" também as conta. */
  participadas: readonly string[];
  /** O conjunto de comandos que a aba Fila pede (`comandosDaFila`). */
  comandos: readonly string[];
  desativados: readonly string[];
  pessoais: readonly string[];
  pessoaisVisiveis: readonly string[];
  /** Filas da organização, para o mapa do seletor (#3876). */
  setores: readonly string[];
  /** `TETO_DAS_PASTAS` — o número que vira "99+" no badge. */
  teto: number;
}

/** Os mesmos seis números da resposta, mais o pessoal e o mapa por fila. */
export interface PlacarDaPassada {
  fila: number;
  automatico: number;
  mine: number;
  all: number;
  closed: number;
  closedTruncada: boolean;
  archived: number;
  archivedTruncada: boolean;
  pessoal: number;
  porFila: Record<string, number>;
}

/**
 * O mínimo de `supabase-js` que este módulo usa.
 *
 * Tipo próprio, e não o client inteiro, para o teste poder passar um dublê que
 * só sabe responder ao `rpc` — e para este módulo não arrastar o client de
 * servidor (que importa `next/headers`) para dentro de um teste unitário.
 */
export interface ClienteDaPassada {
  rpc(
    nome: string,
    argumentos: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

/**
 * Os argumentos da função — SEMPRE posicionais por nome, como o PostgREST pede.
 *
 * As listas viajam explícitas porque são o resultado das réguas do TypeScript.
 * `p_prefiltro` sai de `preFiltroDoComando`, não de um `true` escrito à mão: se
 * amanhã o conjunto de comandos da Fila mudar a ponto de o pré-filtro não valer,
 * a função fica sabendo pela mesma régua que a lista usa.
 */
export function parametrosDaPassada(filtros: FiltrosDaPassada): Record<string, unknown> {
  return {
    p_org: filtros.organizacao,
    p_canal: filtros.canal ?? null,
    p_setor: filtros.setor ?? null,
    p_atendente: filtros.atendente ?? null,
    p_so_nao_lidas: filtros.soNaoLidas,
    p_usuario: filtros.usuario,
    p_participadas: [...filtros.participadas],
    p_comandos: [...filtros.comandos],
    p_prefiltro: preFiltroDoComando(filtros.comandos) !== null,
    p_encerrados: [...STATUS_ENCERRADOS_LISTA],
    p_terminais: [...CONVERSATION_TERMINAL_STATUSES],
    p_desativados: [...filtros.desativados],
    p_pessoais: [...filtros.pessoais],
    p_pessoais_visiveis: [...filtros.pessoaisVisiveis],
    p_setores: [...filtros.setores],
    p_teto: filtros.teto,
  };
}

/** Um número do jsonb, ou `null` quando o campo não veio como número. */
function numero(cru: Record<string, unknown>, campo: string): number | null {
  const valor = cru[campo];
  return typeof valor === "number" && Number.isFinite(valor) ? valor : null;
}

/**
 * Confere a resposta e a traduz para o formato da rota.
 *
 * ⚠️ Fecha para o lado seguro: resposta fora do contrato vira `null` e a rota
 * responde 500, em vez de servir contagem inventada. `null` e `undefined` não
 * podem virar zero — badge zerado é indistinguível de "não há trabalho aqui", e
 * mandar o atendente não procurar o que existe é pior que erro na tela.
 */
export function placarDaPassada(cru: unknown): PlacarDaPassada | null {
  if (!cru || typeof cru !== "object") return null;
  const objeto = cru as Record<string, unknown>;
  const campos = ["fila", "automatico", "mine", "all", "closed", "archived", "pessoal"] as const;
  const lidos = {} as Record<(typeof campos)[number], number>;
  for (const campo of campos) {
    const valor = numero(objeto, campo);
    if (valor === null) return null;
    lidos[campo] = valor;
  }
  const porFilaCru = objeto.por_fila;
  const porFila: Record<string, number> = {};
  if (porFilaCru && typeof porFilaCru === "object") {
    for (const [setor, valor] of Object.entries(porFilaCru as Record<string, unknown>)) {
      if (typeof valor === "number" && Number.isFinite(valor)) porFila[setor] = valor;
    }
  }
  return {
    ...lidos,
    closedTruncada: objeto.closed_truncada === true,
    archivedTruncada: objeto.archived_truncada === true,
    porFila,
  };
}

/**
 * UMA leitura para as seis abas.
 *
 * Devolve `{ erro }` em vez de lançar: a rota já trata falha de contagem com 500
 * e mensagem própria, e um `try/catch` em volta não acrescentaria nada.
 */
export async function lerContagensEmUmaPassada(
  db: ClienteDaPassada,
  filtros: FiltrosDaPassada,
): Promise<{ placar: PlacarDaPassada } | { erro: string }> {
  const resposta = await db.rpc(FUNCAO_DAS_CONTAGENS, parametrosDaPassada(filtros));
  if (resposta.error) return { erro: resposta.error.message };
  const placar = placarDaPassada(resposta.data);
  if (!placar) return { erro: `${FUNCAO_DAS_CONTAGENS} respondeu fora do contrato` };
  return { placar };
}
