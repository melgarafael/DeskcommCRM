/**
 * A MENÇÃO QUE SAI — o envio de `@participante` e `@todos` num grupo (#5879).
 *
 * A leitura já existia (#3566): a menção que CHEGA é gravada em
 * `metadata.mentions` e a exibição troca `@<lid>` pelo nome. Faltava o envio, e
 * este arquivo é a régua dele, num lugar só, para a tela, a rota e o reenvio
 * falarem a mesma língua.
 *
 * ─── O formato, e por que ele é o JID ────────────────────────────────────────
 *
 * Quem envia manda a lista de JIDs dos mencionados (`<dígitos>@lid` ou
 * `<dígitos>@c.us`) — o mesmo endereço que o transporte recebe em
 * `mentions` no `sendText`. Mandar só os dígitos obrigaria o servidor a
 * adivinhar o sufixo, e um LID tratado como telefone vira uma menção a um
 * número que não existe. Medido no transporte por QR (versão 2026.11.1): todo participante
 * dos grupos reais vem como `@lid`, com o telefone à parte (`pn`).
 *
 * O texto leva `@<dígitos>` — é a forma que o WhatsApp exige no corpo para
 * desenhar a menção, e é a mesma forma com que a menção recebida chega (o
 * `body` cru do #3566). Por isso a bolha da mensagem enviada é resolvida pela
 * MESMA função da recebida (`textoComMencoesResolvidas`), sem caminho novo.
 *
 * ─── `@todos` ───────────────────────────────────────────────────────────────
 *
 * Mencionar todos é mandar a lista inteira de participantes em `mentions` com o
 * texto `@todos` no corpo. O WhatsApp notifica quem está na lista mesmo sem o
 * `@<dígitos>` de cada um no texto, e a mensagem não vira um paredão de
 * números. `@todos` não é dígito, então a exibição o deixa como veio.
 */
import { lerMencoesDeGrupo } from "@/lib/messaging/mencoes-de-grupo";
import type { RemetenteDeGrupo } from "@/lib/messaging/remetente-de-grupo";

/** Um JID de participante: dígitos do LID ou do telefone, com o sufixo. */
export const JID_DE_MENCAO = /^(\d{5,40})@(lid|c\.us)$/;

/**
 * O teto da lista. Um grupo do WhatsApp tem no máximo 1024 participantes, e
 * `@todos` manda todos eles: o teto é o do grupo, não um número de conforto.
 */
export const MAXIMO_DE_MENCOES = 1024;

/** O id da opção "todos" na lista do compositor — nunca um JID. */
export const ID_DE_TODOS = "todos";

/** O texto que a opção "todos" escreve no campo e no corpo enviado. */
export const ROTULO_DE_TODOS = "todos";

/**
 * A lista de JIDs que de fato vai ao transporte: só os válidos, sem repetir, na
 * ordem em que vieram. JID malformado é descartado um a um — uma menção ruim
 * não derruba o envio (a menção é enfeite, nunca condição da mensagem).
 */
export function jidsDeMencao(lista: readonly string[] | null | undefined): string[] {
  if (!lista?.length) return [];
  const vistos = new Set<string>();
  for (const jid of lista) {
    if (vistos.size >= MAXIMO_DE_MENCOES) break;
    if (JID_DE_MENCAO.test(jid)) vistos.add(jid);
  }
  return [...vistos];
}

/**
 * O JID no formato que a menção RECEBIDA já é gravada (`{ lid, phone, name }`),
 * para a linha enviada e a recebida terem o mesmo `metadata.mentions`. O nome
 * fica `null`: quem o resolve é o servidor, pelos contatos do CRM.
 */
export function participanteDoJid(jid: string): RemetenteDeGrupo | null {
  const m = JID_DE_MENCAO.exec(jid);
  if (!m) return null;
  const [, digitos, sufixo] = m as unknown as [string, string, "lid" | "c.us"];
  if (sufixo === "lid") return { lid: digitos, phone: null, name: null };
  // Telefone fora do E.164 (8 a 15 dígitos) não entra como telefone: o schema
  // do `group_sender` o recusaria e a menção inteira se perderia na leitura.
  if (digitos.length < 8 || digitos.length > 15) return null;
  return { lid: null, phone: `+${digitos}`, name: null };
}

/**
 * O caminho de volta: as menções gravadas numa linha viram de novo a lista de
 * JIDs. É o que o reenvio usa — a mensagem que falhou sai de novo com as mesmas
 * pessoas marcadas, e não como texto com números soltos.
 */
export function jidsDasMencoesGravadas(mencoes: readonly RemetenteDeGrupo[]): string[] {
  const jids: string[] = [];
  for (const m of mencoes) {
    if (m.lid) jids.push(`${m.lid}@lid`);
    else if (m.phone) jids.push(`${m.phone.replace(/\D/g, "")}@c.us`);
  }
  return jidsDeMencao(jids);
}

/** Os dígitos que o corpo leva para este JID (`@<dígitos>`), ou `null`. */
export function digitosDoJid(jid: string): string | null {
  return JID_DE_MENCAO.exec(jid)?.[1] ?? null;
}

/**
 * O pedaço do corpo de reenvio que leva as menções de uma linha gravada:
 * `{ mentions }` quando ela tinha alguém marcado, `{}` quando não. Os dois
 * reenvios (o botão da bolha e o desacelerado) usam este, e não cada um a sua
 * leitura do `metadata`.
 */
export function mencoesDoReenvio(metadata: unknown): { mentions?: string[] } {
  const jids = jidsDasMencoesGravadas(lerMencoesDeGrupo(metadata));
  return jids.length > 0 ? { mentions: jids } : {};
}
