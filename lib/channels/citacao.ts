/**
 * A CITAÇÃO como pergunta de CANAL (#4880, ponto 2).
 *
 * Quem sabe citar é o ADAPTADOR: ele traduz `OutboundEnvelope.replyToExternalId`
 * para o campo do transporte (`context.message_id` na Cloud API, `replyTo` no
 * intermediário, `reply_to_message_id` no Telegram, o id completo no QR). Um
 * canal cujo adaptador não lê o campo não cita — e prometer a citação ali seria
 * ensinar o modelo a pedir algo que some sem aviso.
 *
 * A lista abaixo é MEDIDA, não deduzida: cada `true` tem o `arquivo:linha` que lê
 * `replyToExternalId`. `tests/unit/citacao-do-send-message-4880.test.ts` relê os
 * adaptadores e reprova se a lista e o código divergirem — inclusive quando um
 * adaptador novo passa a citar e ninguém atualiza isto.
 *
 * Por que uma função aqui e não uma capability da matriz
 * (`CHANNEL_CAPABILITIES`): a matriz é catálogo global e estava em disputa por
 * PRs abertos no dia desta fatia. A pergunta, porém, é a mesma da doutrina
 * (`docs/doctrine/restricao-de-canal.md`, invariante 1): nenhum consumidor
 * pergunta QUEM é o canal, todos perguntam o que ele permite.
 */

/** Provider → o adapter dele cita a mensagem citada? (ver o cabeçalho) */
const CITA_POR_PROVIDER: Readonly<Record<string, boolean>> = {
  // `lib/channels/adapters/waha.ts:436` — id completo por destinatário.
  waha: true,
  // `lib/channels/adapters/meta-cloud.ts:417` — `context.message_id` (#4880, ponto 1).
  meta_cloud: true,
  // `lib/channels/adapters/zernio.ts:215` — `replyTo`.
  zernio: true,
  // `lib/channels/adapters/telegram.ts:125` — `reply_to_message_id`.
  telegram: true,
  // O adapter social (`lib/channels/social/adapter.ts`) NÃO lê o campo.
  zernio_social: false,
  // `lib/channels/adapters/datafy.ts` e `webchat.ts` também não.
  datafy: false,
  webchat: false,
};

/** Este provider sabe citar? Desconhecido/nulo responde `false` (falha fechada). */
export function canalCitaMensagem(provider: string | null | undefined): boolean {
  if (provider === null || provider === undefined) return false;
  return CITA_POR_PROVIDER[provider] === true;
}

/**
 * O provider é um dos que esta lista conhece?
 *
 * Separa "sabe e não cita" (recusa clara, o modelo reenvia sem a citação) de
 * "não sei quem é" (envio solto): recusar por um canal que só não foi lido ainda
 * trocaria a mensagem por um palpite.
 */
export function canalConhecido(provider: string | null | undefined): boolean {
  if (provider === null || provider === undefined) return false;
  return Object.prototype.hasOwnProperty.call(CITA_POR_PROVIDER, provider);
}
