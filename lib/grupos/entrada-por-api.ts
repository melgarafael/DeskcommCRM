/**
 * O CONTROLE DE ENTRADA POR API (#6346, decisão B) — a chave por NÚMERO que
 * permite às rotas com token `dsk_…` ler pendentes, aprovar, recusar, remover
 * participante e ligar/desligar a aprovação de entrada do grupo.
 *
 * ─── O que ela decide ──────────────────────────────────────────────────────
 *
 * Desligada (o padrão, e o estado de quem nunca tocou nela), TODAS as rotas
 * de entrada em grupo chamadas por chave respondem 403
 * `controle_de_entrada_por_api_desligado` sem falar com o WhatsApp. A chave
 * de API não liga esta opção sozinha: só um Gerente a liga em
 * Conexões › Grupos. Ligada, as mesmas rotas operam normalmente, com os
 * portões de escopo, papel, teto de escrita e auditoria de sempre.
 *
 * ─── Por que isto mora no `metadata` ───────────────────────────────────────
 *
 * A casa é `channel_sessions.metadata` (jsonb, já existente), a mesma da
 * liberação da leitura (#5365) e da chave de grupos novos (#5849): um booleano
 * de tela não paga migration, e a chave nasce AUSENTE — ausente é "desligada",
 * que é o comportamento seguro. Um único dono da leitura e da escrita evita
 * que a tela e as rotas divirjam no nome da chave.
 */
export const CHAVE_CONTROLE_DE_ENTRADA_POR_API = "controle_de_entrada_por_api";

/** `true` só com `true` explícito: chave ausente é "desligada". */
export function lerControleDeEntradaPorApi(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  return (metadata as Record<string, unknown>)[CHAVE_CONTROLE_DE_ENTRADA_POR_API] === true;
}

/**
 * Leitura-modifica-escrita de UMA chave: as outras (`leitura_de_grupos_liberada`,
 * `ligar_grupos_novos`, `guardar_historico`, `ai_gate*`, `onboarding`) são
 * relidas antes da escrita para voltarem como estavam.
 */
export function metadataComControleDeEntradaPorApi(
  metadata: unknown,
  ligado: boolean,
): Record<string, unknown> {
  const base =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  return { ...base, [CHAVE_CONTROLE_DE_ENTRADA_POR_API]: ligado };
}
