/**
 * E-mail selecionado pela ferramenta; o servidor comprova que ele está na mensagem real do turno.
 *
 * Mesma estrutura do nome (`lib/contacts/nome-informado.ts`): quem prova a ORIGEM é o contexto do
 * runtime (`origemConfiavelDoNome` — job `inbound_turn`, contato, conversa, mensagem e revisão
 * amarrados), e o texto conferido é o da mensagem de entrada relida no banco, nunca o `trecho`
 * que o modelo escreveu. Sem isso o modelo poderia gravar um e-mail inventado, ou um que não
 * foi dito nesta mensagem.
 *
 * ⚠️ O que esta conferência NÃO prova: de quem é o e-mail. "Manda para o meu contador, em
 * fulano@exemplo.com" tem o e-mail na mensagem. Escolher o e-mail do PRÓPRIO cliente continua
 * sendo trabalho da ferramenta; aqui só se garante que o valor foi escrito pelo cliente neste turno.
 */
import type { Queryable } from "@/lib/agent-engine/queue/queue";
import type { NomeDoTurnoIds } from "@/lib/contacts/nome-informado";

/** O que separa um e-mail do texto em volta. Dois-pontos entra por causa de `mailto:`. */
const SEPARADORES = /[\s<>()[\]{},;:"'`|]+/u;

/**
 * O e-mail aparece, INTEIRO, no texto? Compara sem diferenciar maiúsculas, palavra por palavra.
 *
 * Não é busca de trecho: `ana@exemplo.com` não está em "mariana@exemplo.com.br". A pontuação de
 * fim de frase ("…em ana@exemplo.com.") é tirada antes de comparar.
 */
export function emailApareceNaMensagem(email: string, textoOriginal: string): boolean {
  const alvo = email.trim().toLowerCase();
  if (alvo === "") return false;
  return textoOriginal
    .toLowerCase()
    .split(SEPARADORES)
    .some((palavra) => palavra.includes("@") && palavra.replace(/[.!?]+$/u, "") === alvo);
}

// Só a mensagem de ENTRADA, de texto, do turno comprovado: organização, contato, conversa,
// mensagem e revisão vêm do runtime, não do modelo. Em grupo quem escreve não é o contato.
const LER = `select m.body
 from messages m
 join conversations cv on cv.id=m.conversation_id and cv.organization_id=m.organization_id
 where m.organization_id=$1 and cv.contact_id=$2 and cv.id=$3 and m.id=$4
   and m.direction='inbound' and m.type='text'
   and m.service_revision=$5 and cv.service_revision=$5 and not cv.is_group`;

/** O texto da mensagem de entrada do turno, ou `null` quando ela não é deste escopo. */
export async function lerMensagemDoTurno(db: Queryable, ids: NomeDoTurnoIds): Promise<string | null> {
  const { rows } = await db.query<{ body: string | null }>(LER, [
    ids.organizationId,
    ids.contactId,
    ids.conversationId,
    ids.messageId,
    ids.serviceRevision,
  ]);
  const corpo = rows[0]?.body;
  return typeof corpo === "string" ? corpo : null;
}
