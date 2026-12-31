/**
 * A CHAVE POR NÚMERO "Ligar grupos novos automaticamente" (#5849).
 *
 * ─── O que ela decide ──────────────────────────────────────────────────────
 *
 * Desligada (o padrão, e o estado de quem nunca tocou nela), todo grupo novo
 * nasce FORA da inbox: a entrada descarta a mensagem até alguém ligar o grupo
 * à mão em Conexões › Grupos. É o comportamento de sempre.
 *
 * Ligada, a entrada que encontra mensagem de um grupo sem linha ligada cria a
 * linha com `enabled = true` e `ia_responde = false`: o grupo entra já na
 * inbox, e a IA continua calada nele até o operador ligar a chave dela — as
 * duas decisões são separadas de propósito (#2729).
 *
 * Um grupo que o operador DESLIGOU à mão não volta a ligar pela chave: a linha
 * desligada é uma decisão dele, e a chave fala de grupo NOVO. Ver
 * `ligarGrupoNovo` em `lib/grupos/ingest.ts`.
 *
 * ─── Por que isto mora no `metadata` ───────────────────────────────────────
 *
 * A casa é `channel_sessions.metadata` (jsonb, já existente), a mesma da
 * liberação da leitura (#5365) e da opção por conexão da #999: um booleano de
 * tela não paga migration, e a chave nasce AUSENTE — ausente é "desligada",
 * que é o comportamento de hoje.
 *
 * A chave e a leitura moram AQUI porque quem grava (o serviço, pela rota) e
 * quem decide na entrada (`lib/grupos/ingest.ts`) e na (re)conexão
 * (`sincronizarRecebimentoDeGrupos`) leem da mesma função. Duas cópias da
 * chave divergiriam na primeira mudança de nome, e o número pararia de receber
 * grupo em silêncio.
 */
export const CHAVE_LIGAR_GRUPOS_NOVOS = "ligar_grupos_novos";

/** `true` só com `true` explícito: chave ausente é "desligada". */
export function lerLigarGruposNovos(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  return (metadata as Record<string, unknown>)[CHAVE_LIGAR_GRUPOS_NOVOS] === true;
}

/**
 * Leitura-modifica-escrita de UMA chave. Sem RPC não há escrita atômica de
 * chave em jsonb; as outras chaves (`leitura_de_grupos_liberada`,
 * `guardar_historico`, `ai_gate*`, `onboarding`) são relidas antes da escrita
 * para voltarem como estavam.
 */
export function metadataComLigarGruposNovos(metadata: unknown, ligado: boolean): Record<string, unknown> {
  const base =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  return { ...base, [CHAVE_LIGAR_GRUPOS_NOVOS]: ligado };
}
