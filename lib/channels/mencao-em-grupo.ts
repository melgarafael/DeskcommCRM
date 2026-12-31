/**
 * A MENÇÃO EM GRUPO como pergunta de CANAL (#5879).
 *
 * Quem sabe mencionar é o ADAPTADOR: ele lista os participantes do grupo
 * (`ChannelAdapter.participantesDoGrupo`) e leva `OutboundEnvelope.mentions` ao
 * transporte. A tela precisa decidir ANTES de ter um adapter em mãos se o `@`
 * da resposta abre a lista, e é para ela que esta tabela existe — pura, sem
 * importar adapter nenhum, para caber no pacote do navegador.
 *
 * Mesmo desenho de `lib/channels/citacao.ts`: a tabela é MEDIDA, e
 * `tests/unit/mencao-em-grupo-5879.test.ts` reprova se ela divergir dos
 * adaptadores que implementam `participantesDoGrupo`.
 */

/** Provider → o adapter dele menciona participantes em grupo? */
const MENCIONA_POR_PROVIDER: Readonly<Record<string, boolean>> = {
  // `lib/channels/adapters/waha.ts` — `participantesDoGrupo` + `mentions` no envio de texto.
  waha: true,
};

/** Este provider menciona em grupo? Desconhecido/nulo responde `false` (falha fechada). */
export function canalMencionaEmGrupo(provider: string | null | undefined): boolean {
  if (provider === null || provider === undefined) return false;
  return MENCIONA_POR_PROVIDER[provider] === true;
}

/** Os providers da tabela que mencionam — para o teste comparar com os adapters. */
export function provedoresQueMencionamEmGrupo(): string[] {
  return Object.keys(MENCIONA_POR_PROVIDER).filter((p) => MENCIONA_POR_PROVIDER[p]);
}
