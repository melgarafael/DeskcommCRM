/**
 * A MARCA DA CONVERSA NOVA, na gravação (#5893).
 *
 * `messages.abre_conversa` responde uma pergunta só: **esta saída é a primeira
 * mensagem da conversa?** Isto é, a conversa não tinha NENHUMA mensagem antes —
 * nem recebida, nem enviada. É a régua do aviso de ritmo
 * (`lib/messaging/ritmo-de-conversas-novas.ts`), e ela mora na GRAVAÇÃO porque
 * este handler é o único ponto por onde passam tela, token, MCP e IA: contar no
 * envio da tela deixaria de fora justamente o laço que queimou o número de quem
 * abriu a issue, e contar em dois lugares daria dois totais para a mesma
 * pergunta.
 *
 * ## Por que não reaproveitar `pacing_ledger.abordagem`
 *
 * O motor já classifica a primeira mensagem a um lead como *abordagem*, por
 * número (#3851). Só que `pacing_ledger` é escrito por quem passa pelo
 * `before_send` — a tela não passa (é o motivo escrito no cabeçalho de
 * `ritmo-do-envio-por-token.ts`), e o caso medido na #5893 foi exatamente o
 * envio da tela. A marca na mensagem não substitui aquela: a régua do teto do
 * motor continua sendo o ledger. Aqui a pergunta é outra ("a conversa nascia
 * agora?"), e a resposta tem de existir para todo envio.
 *
 * ## Resposta nunca conta — e é de graça
 *
 * Uma resposta só existe porque alguém escreveu antes, e a mensagem recebida já
 * está na conversa quando o atendente responde. Então a contagem "existe alguma
 * mensagem nesta conversa?" responde `não` só para quem está abrindo. Nenhum
 * `case` por direção é necessário, e a regra não pode divergir da que a tela
 * mostra.
 *
 * ## Leitura que falha não marca
 *
 * Se o banco não responder, a mensagem é gravada SEM a marca. O contrário
 * (`true` por omissão) inflaria a contagem com conversas que não são novas, e um
 * aviso que exagera é um aviso que se aprende a ignorar — o custo de perder uma
 * marca numa falha de leitura é uma contagem a menos, não um alarme falso.
 *
 * ## Concorrência
 *
 * Duas saídas simultâneas numa conversa VIRGEM leem `true` as duas e marcam as
 * duas: a contagem erra para cima. É o mesmo limite já declarado no freio por
 * token (não há lock por número acessível pelo PostgREST), e para um aviso é
 * aceitável — o número que a faixa mostra pode adiantar uma unidade.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** O mínimo de cliente que a conta precisa — facilita o duplo de teste. */
export type ClienteDeLeitura = Pick<SupabaseClient, "from">;

/**
 * A conversa ainda não tem mensagem nenhuma? `false` quando tem, e também
 * quando a leitura falha (ver o cabeçalho: nunca marca por omissão).
 */
export async function conversaSemMensagemAnterior(
  db: ClienteDeLeitura,
  entrada: { organizationId: string; conversationId: string },
): Promise<boolean> {
  const { count, error } = await db
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", entrada.organizationId)
    .eq("conversation_id", entrada.conversationId);
  if (error) return false;
  return (count ?? 0) === 0;
}
