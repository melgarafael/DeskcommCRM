import { z } from "zod";

import { ROTULO_DO_TIPO } from "@/lib/messaging/previa-da-mensagem";

import { NOTIFY_KINDS } from "./kinds";
import { NOTIFY_UI_CATEGORIES } from "./prefs";

export const PUSH_PAYLOAD_MAX = 140;

/**
 * O contrato com o funil (`./web_push.ts`), que decide o que aparece com a
 * tela bloqueada (`./tela-bloqueada.ts`):
 *
 * - `title` é QUEM (nome do contato, título do negócio) ou uma frase fixa —
 *   nunca o conteúdo;
 * - `body` é o conteúdo;
 * - `corpoSemPrevia` é o corpo que pode aparecer no modo "só quem mandou".
 *   Ausente = corpo vazio nesse modo. Nunca sai do servidor.
 */
export const pushPayloadSchema = z.object({
  title: z.string().min(1),
  body: z.string(),
  tag: z.string().optional(),
  href: z.string().optional(),
  icon: z.string().optional(),
  corpoSemPrevia: z.string().optional(),
  /**
   * O tipo do aviso, para o funil não mandar a aparelho que o calou
   * (`push_subscriptions.tipos_calados`). Ausente = chega sempre. Nunca sai do
   * servidor.
   */
  tipo: z.enum(NOTIFY_UI_CATEGORIES).optional(),
});

export type PushPayload = z.infer<typeof pushPayloadSchema>;

/**
 * A marca que um push pode dizer — e a única que ele pode dizer: a DA
 * ORGANIZAÇÃO.
 *
 * `marcaDaSaida` responde sempre um nome. Quando ninguém configurou nada, o que
 * volta é o nome da instalação, o do `.env` ou o padrão do produto — e anunciar
 * esse nome no título de quem atende duas empresas não distingue nada, porque as
 * duas organizações receberiam o MESMO texto. Por isso o push só fala de marca
 * quando a camada que venceu o nome é a própria organização
 * (`origens.nome`, de `lib/branding/resolve.ts`): é o dado que
 * `montarPayloadDeInbound` descartava, e a organização sem marca continua sem
 * prefixo em vez de ganhar um inventado.
 */
export function marcaDaOrganizacaoNoPush(
  marca: { nome: string; origens: { nome: string } } | null | undefined,
): string | null {
  if (!marca || marca.origens.nome !== "organizacao") return null;
  return marca.nome.trim() || null;
}

export function montarPayloadDeInbound(input: {
  /** A marca da organização do chamado (`marcaDaOrganizacaoNoPush`), ou `null`. */
  brand: string | null;
  conversationId: string | null;
  preview: string;
  contactName?: string | null;
  icon?: string | null;
  corpoSemPrevia?: string;
}): PushPayload {
  const quem = input.contactName?.trim() || "Nova mensagem";
  // "Empresa X · Maria": a empresa vem PRIMEIRO porque é o que muda entre um
  // push e o outro de quem atende duas organizações no mesmo aparelho — o nome
  // do contato é o mesmo dado que já estava lá.
  const marca = input.brand?.trim() ?? "";
  const title = marca ? truncar(`${marca} · ${quem}`) : quem;
  const body = truncar(input.preview);
  const prefixo = NOTIFY_KINDS.message_inbound.tagPrefix;
  const tag = input.conversationId ? `${prefixo}:${input.conversationId}` : prefixo;
  const href = input.conversationId ? `/app/inbox?id=${input.conversationId}` : "/app/inbox";
  const icon = input.icon?.trim() || undefined;
  return { title, body, tag, href, icon, corpoSemPrevia: input.corpoSemPrevia, tipo: "message" };
}

const NOVA_MENSAGEM = "Nova mensagem";

/**
 * O corpo do aviso de uma mensagem recebida, com e sem a prévia. Texto mostra
 * o começo; os outros tipos dizem o tipo com a palavra do balão
 * (`ROTULO_DO_TIPO`) — a legenda de mídia fica de fora, como sempre ficou.
 */
export function corpoDoAvisoDeMensagem(
  tipo: string,
  previa: string | null | undefined,
): { body: string; corpoSemPrevia: string } {
  if (tipo === "text") return { body: truncar(previa?.trim() || NOVA_MENSAGEM), corpoSemPrevia: NOVA_MENSAGEM };
  const rotulo = Object.hasOwn(ROTULO_DO_TIPO, tipo) ? ROTULO_DO_TIPO[tipo]! : NOVA_MENSAGEM;
  return { body: rotulo, corpoSemPrevia: rotulo };
}

export function truncar(text: string): string {
  const t = text.trim().replace(/\s+/g, " ");
  if (t.length <= PUSH_PAYLOAD_MAX) return t;
  return `${t.slice(0, PUSH_PAYLOAD_MAX - 1)}…`;
}
