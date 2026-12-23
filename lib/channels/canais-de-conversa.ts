import { leComentarios, SOCIAL_NETWORKS } from "./social/catalog";

/**
 * O QUE PODE SER GRAVADO EM `conversations.channel`.
 *
 * ## O defeito que este arquivo fecha
 *
 * Duas listas precisavam concordar e nada as ligava:
 *
 *   1. `SOCIAL_NETWORKS[].inbox` — em TypeScript, decide se uma rede pode ter
 *      atendimento no CRM. Hoje: Instagram, Facebook e TikTok.
 *   2. `conversations_channel_check` — no banco, decide o que a coluna aceita.
 *      Hoje: `whatsapp`, `instagram`, `facebook`, `telegram`, `webchat`, `tiktok`,
 *      `youtube`.
 *
 * `lib/channels/zernio/ingest.ts` grava a plataforma **crua** na coluna
 * (`.update({ channel: input.socialMessage.platform })`). Marcar `inbox: true`
 * numa rede nova — uma linha, plausível, sem nada avisando — passava por toda a
 * validação de TypeScript e morria no INSERT com `23514`.
 *
 * E o modo de falha é o pior: o webhook do provedor **reentrega**. Cada
 * reentrega dá 500 de novo, para sempre, sem ninguém do lado de cá sabendo por
 * quê — a tela de Conexões mostra a conta ligada e a conversa nunca aparece.
 *
 * ## Por que DERIVAR em vez de escrever a lista
 *
 * Escrever `["whatsapp", "instagram", "facebook"]` aqui criaria uma TERCEIRA
 * lista para manter em sincronia — o defeito que este arquivo existe para
 * matar, uma camada acima. Derivando do catálogo, marcar `inbox: true` numa
 * rede nova muda ESTE símbolo, e o invariante
 * `vocabulario-banco-x-typescript` reprova até que a migration correspondente
 * acrescente o valor ao CHECK.
 *
 * ## `youtube` entra pela segunda pergunta do catálogo
 *
 * `inbox: false` continua sendo a verdade do YouTube: ele NÃO recebe mensagem
 * direta por webhook. Mas o comentário lido de um vídeo vira conversa na Inbox
 * (#5756), e `conversations.channel` precisa aceitar `youtube`. A derivação lê
 * `inbox || comentarios`: cada rede entra pelo motivo que declarou, e a migration
 * 9769 acrescenta `youtube` ao mesmo CHECK que o invariante confere.
 *
 * Ou seja: a divergência deixa de ser possível em silêncio. Ou as duas listas
 * andam juntas, ou o CI reprova.
 *
 * ## `whatsapp` é o membro que não vem do catálogo
 *
 * Ele precede as redes sociais e não tem entrada em `SOCIAL_NETWORKS` — o canal
 * dele é o WAHA/Meta, não o intermediário social. Fica explícito aqui, e é a
 * única parte escrita à mão.
 *
 * ## `telegram` é o segundo, pelo motivo inverso
 *
 * O Telegram APARECE em `SOCIAL_NETWORKS` (issue #3440), mas com `inbox: false`
 * e como rede do PARCEIRO: aquele Telegram é o do intermediário. O canal nativo
 * é o bot do @BotFather, outro provider (`telegram`), com outra ingestão e outro
 * adapter. Derivar do catálogo daria o valor certo pelo motivo errado, e no dia
 * em que o parceiro ligasse `inbox` ali o nosso valor viraria refém da decisão
 * dele.
 *
 * ## `webchat` é o terceiro, e também fica escrito à mão
 *
 * O chat no site (Spec 36) não é rede social: não há catálogo de onde derivá-lo.
 * O valor é o do provider `webchat`, e a coluna `conversations.channel` o aceita
 * pelo mesmo CHECK que o Telegram ganhou (migração 9342, a do Telegram; o chat no site soma o valor na 9471).
 *
 * ## `email` é o quarto, escrito à mão pelo mesmo motivo
 *
 * O e-mail de atendimento (#1121) não é rede social nem intermediário: tem
 * provider próprio (`email`) e a conversa que ele abre leva `channel = 'email'`
 * — valor que a migration da fatia T1 acrescenta ao `conversations_channel_check`.
 */
export const CANAIS_DE_CONVERSA = [
  "whatsapp",
  "telegram",
  // SMS (#4415): canal próprio, não rede do catálogo do parceiro.
  "sms",
  "webchat",
  "email",
  ...SOCIAL_NETWORKS.filter((rede) => rede.inbox || leComentarios(rede.id)).map(
    (rede) => rede.id,
  ),
] as const satisfies readonly string[];

export type CanalDeConversa = (typeof CANAIS_DE_CONVERSA)[number];

/**
 * `true` quando este valor pode ir para `conversations.channel`.
 *
 * Aceita `string` de propósito: quem chama está com um valor vindo do
 * provedor externo, não de um tipo nosso.
 */
export function ehCanalDeConversa(valor: string | null | undefined): boolean {
  return typeof valor === "string" && (CANAIS_DE_CONVERSA as readonly string[]).includes(valor);
}
