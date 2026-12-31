/**
 * A LIBERAÇÃO DA LEITURA DE GRUPOS (#5365) — a decisão do operador que
 * sobrevive à (re)conexão do número.
 *
 * ─── Por que isto mora no `metadata` ───────────────────────────────────────
 *
 * `ignore.groups` é do CANAL, mas quem manda nele é o CRM: a (re)conexão
 * ressincroniza o filtro a partir de `channel_session_groups`
 * (`sincronizarRecebimentoDeGrupos`) e, com ZERO grupos ligados, volta o filtro
 * para "ignorar grupos". Sem um registro nosso, a liberação feita pela aba
 * duraria até a próxima conexão — o operador seguiria o passo "reinicie a
 * sessão" pelo próprio CRM e o conserto seria desfeito.
 *
 * A casa do registro é `channel_sessions.metadata` (jsonb, já existente), a
 * mesma da opção por conexão da #999: um booleano de tela não paga uma
 * migration, e a chave nasce AUSENTE — o default é "não liberada", que é o
 * comportamento de sempre (sessão nova nasce ignorando grupos).
 *
 * ─── Régua única ───────────────────────────────────────────────────────────
 *
 * A chave e a leitura moram AQUI: quem grava (serviço) e quem decide o filtro
 * na (re)conexão (`sincronizarRecebimentoDeGrupos`) leem da mesma função. Duas
 * cópias da chave divergiriam na primeira mudança de nome, e a liberação
 * deixaria de ser respeitada em silêncio.
 */
export const CHAVE_LEITURA_DE_GRUPOS_LIBERADA = "leitura_de_grupos_liberada";

/** `true` só com `true` explícito: chave ausente é "não liberada". */
export function lerLeituraDeGruposLiberada(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  return (metadata as Record<string, unknown>)[CHAVE_LEITURA_DE_GRUPOS_LIBERADA] === true;
}

/**
 * Leitura-modifica-escrita de UMA chave. Sem RPC não há escrita atômica de
 * chave em jsonb (RPC nova é migration, proibida aqui); as outras chaves
 * (`guardar_historico`, `ai_gate*`, `onboarding`) são relidas antes da escrita
 * para voltarem como estavam.
 */
export function metadataComLeituraLiberada(metadata: unknown, liberada: boolean): Record<string, unknown> {
  const base =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  return { ...base, [CHAVE_LEITURA_DE_GRUPOS_LIBERADA]: liberada };
}
