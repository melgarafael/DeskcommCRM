/**
 * QUANTOS DESTINATÁRIOS VÃO FALHAR POR CAUSA DO MODO DE TESTE DO NÚMERO (#5386).
 *
 * A trava já existe e é do canal: no `pre_go_live`, só os números da lista de
 * teste recebem, e cada mensagem fora da lista nasce `failed` com o texto
 * "Envio automático bloqueado pelo modo de teste do canal." (ver
 * `app/api/v1/messages/_handler.ts`). A consequência prática é que o operador
 * aperta "Iniciar envio" numa campanha de 800 e vê 800 falhas — o aviso só
 * chegava depois, destinatário por destinatário.
 *
 * ─── O MESMO SINAL DA TRAVA, nunca uma cópia ────────────────────────────────
 *
 * `preGoLiveAtivo` e `contatoPodeTestar` são as funções que o gate do envio usa
 * (`decidirPreGoLiveDoCanalViaSupabase`). Repetir a regra aqui — "se o metadata
 * tem tal chave…" — faria a tela prometer um número que a trava não cumpre no
 * dia em que a regra mudasse. A contagem é a mesma pergunta, feita antes.
 *
 * ─── Por que só a fila PENDENTE ─────────────────────────────────────────────
 *
 * "Vão falhar" é futuro: quem já saiu, já falhou ou foi excluído não entra na
 * conta. O aviso some sozinho quando não há mais ninguém a perder.
 *
 * ─── O número é o PRINCIPAL ─────────────────────────────────────────────────
 *
 * Com rodízio (`channel_session_ids`), cada destinatário sai pelo número que a
 * rodada escolher, e cada número tem a sua própria lista de teste — a contagem
 * exata por destinatário só existe no despacho. Aqui o aviso fala do número
 * principal da campanha (`channel_session_id`), que é o que a tela nomeia; os
 * demais continuam cobertos pela frase por destinatário, que já diz o número.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { contatoPodeTestar, preGoLiveAtivo } from "@/lib/ai/elegibilidade/pre-go-live";

/** Teto de linhas por página da leitura de destinatários (o mesmo do PostgREST). */
const PAGINA = 1000;

export interface AvisoDoModoDeTeste {
  /** Destinatários ainda na fila que a trava vai recusar. Sempre maior que zero. */
  vao_falhar: number;
}

type LinhaDaFila = {
  recipient_address: string | null;
  contacts: { social_identity: string | null } | null;
};

/**
 * O aviso para a tela, ou `null` quando não há o que avisar: canal sem modo de
 * teste, número de e-mail (não é `channel_sessions`), ou fila inteira dentro da
 * lista de teste. Falha de leitura também devolve `null` — o aviso é
 * informação; não pode derrubar a tela da campanha.
 */
export async function avisoDoModoDeTesteDoCanal(
  db: SupabaseClient,
  entrada: { organizationId: string; channelSessionId: string | null; campaignId: string },
): Promise<AvisoDoModoDeTeste | null> {
  if (entrada.channelSessionId === null) return null;

  const { data: canal, error: erroDoCanal } = await db
    .from("channel_sessions")
    .select("metadata")
    .eq("organization_id", entrada.organizationId)
    .eq("id", entrada.channelSessionId)
    .maybeSingle();
  if (erroDoCanal || !canal) return null;

  const metadata = (canal as { metadata: unknown }).metadata;
  if (!preGoLiveAtivo(metadata)) return null;

  let vaoFalhar = 0;
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await db
      .from("campaign_recipients")
      .select("recipient_address, contacts(social_identity)")
      .eq("organization_id", entrada.organizationId)
      .eq("campaign_id", entrada.campaignId)
      .eq("status", "pending")
      .order("id", { ascending: true })
      .range(de, de + PAGINA - 1);
    if (error) return null;

    const linhas = (data ?? []) as unknown as LinhaDaFila[];
    for (const linha of linhas) {
      if (
        !contatoPodeTestar(
          {
            // O endereço do canal é o telefone no WhatsApp (gravado na
            // preparação); a identidade social vem do contato, para o testador
            // que entra por Instagram/Facebook.
            telefone: linha.recipient_address,
            identidadeSocial: linha.contacts?.social_identity ?? null,
          },
          metadata,
        )
      ) {
        vaoFalhar++;
      }
    }
    if (linhas.length < PAGINA) break;
  }

  return vaoFalhar > 0 ? { vao_falhar: vaoFalhar } : null;
}
