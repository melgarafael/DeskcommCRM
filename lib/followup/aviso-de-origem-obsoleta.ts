/**
 * #5545 — O AVISO na Central quando o follow-up da etapa NÃO nasce porque o
 * atendimento do contato já não é o mesmo do evento.
 *
 * ─── O silêncio que este arquivo fecha ──────────────────────────────────────
 *
 * Mover o card DEPOIS de encerrar o atendimento é o caso comum de quem opera o
 * funil — e é exatamente o caso em que a portaria da origem recusa. O caminho,
 * medido ponta a ponta:
 *
 *   1. o emissor carimba `service_origin` no `event_log` no instante do
 *      movimento (`fn_emit_event` / `service_origin` `kind='command'`);
 *   2. `insereEnrollment` (produtor) chama `serviceForEvent` →
 *      `fn_service_event_origin`, que levanta `service_stale` (40001) quando a
 *      fronteira vigente está `closed`/`resolved`/`archived`, quando
 *      `demanda_fechada_em` não é nulo, ou quando ela difere do retrato do
 *      evento (`supabase/baseline.sql`, último bloco da função);
 *   3. `serviceForEvent` traduz 40001 em `null`;
 *   4. `insereEnrollment` devolve `reason: "stale_origin"`;
 *   5. o produtor só incrementa `skipped_stale_origin`, e o dreno DESCARTA o
 *      `detail` quando o desfecho é `ok`. Nem Central, nem timeline: o card
 *      fica parado na etapa, o cliente não recebe retomada e ninguém sabe.
 *
 * ─── Por que AVISAR — e por que, nos gatilhos de negócio, o aviso virou resíduo ─
 *
 * Abrir um atendimento novo ao mover o card mudava a regra da fronteira do
 * atendimento, e por isso era decisão do mantenedor. Avisar era aditivo: o caso
 * que não inscrevia passava a ter dono visível — a opção 2 da issue, no mesmo
 * desenho do aviso de sequência parada no modo assistido
 * (`lib/automation/parada-no-assistido.ts`, `avisarSequenciaParada`).
 *
 * A decisão veio (doc 478 = A, #5745): os gatilhos «Etapa do funil» e «Negócio
 * criado» passam a ABRIR o atendimento quando a origem do evento não serve
 * (`lib/followup/fronteira-do-enrollment.ts`), como a inscrição manual. Os
 * adaptadores de produção desses dois gatilhos não devolvem mais
 * `stale_origin`; a chamada a este aviso nos handlers deles ficou como resíduo,
 * guardada pelo contrato (`reason` ainda admite o valor). Os gatilhos de caso e
 * de retorno seguem devolvendo `stale_origin`, mas não chamam este aviso.
 *
 * ─── As escolhas ────────────────────────────────────────────────────────────
 *
 * `kind = "other"` + `ref_kind = "lead"`: mesmo par dos outros avisos de
 * negócio (`lib/leads/aviso-de-etapa.handler.ts`,
 * `lib/agent-engine/agent/aviso-de-destino-recusado.ts`) — a Central já tem
 * destino "Abrir negócio" para ele, sem migration.
 *
 * Título SEM dado pessoal e no idioma da ORGANIZAÇÃO: a Central mostra título e
 * corpo como foram gravados, e o título do negócio costuma ser o nome ou o
 * telefone do cliente.
 *
 * NUNCA LANÇA: o aviso é acessório. Sem ele o defeito volta (silêncio), mas
 * derrubar o dreno do `event_log` por causa dele trocaria um recado invisível
 * por uma fila parada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";

/** A marca do aviso — é o título que a tela da Central mostra. */
export const TITULO_AVISO_DE_ORIGEM_OBSOLETA = "Follow-up não iniciado porque o atendimento mudou";

export function tituloDoAvisoDeOrigemObsoleta(idioma: Idioma): string {
  return traduzir(TITULO_AVISO_DE_ORIGEM_OBSOLETA, idioma);
}

/**
 * O corpo diz o MOTIVO e a SAÍDA. O motivo é a recusa da fronteira, não um
 * palpite: o follow-up não começa sobre atendimento encerrado, e o contato
 * continua no card esperando alguém decidir.
 */
export function corpoDoAvisoDeOrigemObsoleta(quantas: number, idioma: Idioma): string {
  const corpo =
    quantas === 1
      ? traduzir(
          "O contato entrou numa etapa que inscreve o follow-up, mas a inscrição não foi feita: o atendimento dele estava encerrado (ou mudou depois que o card foi movido), e um follow-up não começa sobre um atendimento encerrado. Se quiser que ele comece, inscreva o contato pelo painel dele na conversa; marque como resolvido para descartar.",
          idioma,
        )
      : traduzir(
          "O contato entrou numa etapa com {quantas} follow-ups armados, mas nenhuma inscrição foi feita: o atendimento dele estava encerrado (ou mudou depois que o card foi movido), e um follow-up não começa sobre um atendimento encerrado. Se quiser que eles comecem, inscreva o contato pelo painel dele na conversa; marque como resolvido para descartar.",
          idioma,
        );
  // `{quantas}` depois de traduzir: o número é nosso, a frase é do dicionário.
  return corpo.replace("{quantas}", String(quantas));
}

async function idiomaDaOrganizacao(admin: SupabaseClient, organizationId: string): Promise<Idioma> {
  const { data } = await admin
    .from("organizations")
    .select("locale")
    .eq("id", organizationId)
    .maybeSingle();
  return normalizarIdioma((data as { locale?: string | null } | null)?.locale);
}

/**
 * Abre o aviso na Central. Fire-and-forget: falha vira log, nunca exceção —
 * mesma regra de `avisarSequenciaParada`.
 *
 * Sem dedup de propósito, igual ao irmão: o evento sai do dreno quando o
 * gatilho responde `skipped`, então o mesmo card não reprocessa esta linha. Um
 * card que entra, sai e volta para a etapa abre um aviso novo — e isso é
 * honesto, porque a segunda entrada também não inscreveu.
 */
export async function avisarOrigemObsoleta(
  admin: SupabaseClient,
  entrada: { organizationId: string; leadId: string; quantas: number },
): Promise<void> {
  try {
    const idioma = await idiomaDaOrganizacao(admin, entrada.organizationId);
    const { error } = await admin.from("agent_inbox_items").insert({
      organization_id: entrada.organizationId,
      kind: "other",
      severity: "warn",
      title: tituloDoAvisoDeOrigemObsoleta(idioma),
      body: corpoDoAvisoDeOrigemObsoleta(entrada.quantas, idioma),
      ref_kind: "lead",
      ref_id: entrada.leadId,
    });
    if (error) throw new Error(error.message);
  } catch (err) {
    logger.error("[followup] aviso de origem obsoleta não entrou na Central", {
      organization_id: entrada.organizationId,
      lead_id: entrada.leadId,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
  }
}
