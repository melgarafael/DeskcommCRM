import type { SupabaseClient } from "@supabase/supabase-js";

import { ehSemCanalDeAtendimento } from "@/lib/atendimento/erro-de-canal";
import type { ServiceBoundary } from "@/lib/atendimento/fronteira";
import { beginServiceAtOrigin, serviceForEvent } from "@/lib/atendimento/origem";

/**
 * A FRONTEIRA DE ATENDIMENTO DE UMA INSCRIÇÃO AUTOMÁTICA (#5501).
 *
 * ─── O defeito medido ──────────────────────────────────────────────────────
 *
 * Os gatilhos automáticos (`stage_change`, `lead_created`) inscreviam o contato
 * com a fronteira RESOLVIDA A PARTIR DO EVENTO (`fn_service_event_origin`). Quando
 * essa resolução não serve — o retrato é `absent` num evento cujo atendimento já
 * mudou, a observação falhou (`origin_capture_failed`), o evento é anterior ao
 * número pareado —, a função levanta `service_stale`, `serviceForEvent` devolve
 * `null` e o produtor desistia com `stale_origin`: **o negócio entrava na etapa,
 * o fluxo estava ativo, e a fila ficava zerada sem erro em lugar nenhum.**
 *
 * ─── Por que abrir o atendimento, e não desistir ──────────────────────────
 *
 * Um follow-up NÃO é a continuação do atendimento que gerou o evento: é uma
 * sequência NOVA, que fala com o contato no canal da organização. Quem inscreve
 * à mão já faz exatamente isso — `lib/followup/enroll.ts` chama
 * `beginServiceAtOrigin`, e é por isso que o contorno da issue
 * (`crm_enroll_followup_flow`) funcionava enquanto o gatilho não. Duas réguas
 * para o mesmo fato davam "funciona pelo painel, não funciona pela etapa"; aqui
 * elas passam a ser UMA: resolve a origem do evento quando ela serve, e abre o
 * atendimento quando não serve.
 *
 * Sem número conectado a abertura levanta `service_channel_not_found`
 * (`lib/atendimento/erro-de-canal.ts`) — aí não há por onde escrever, e a
 * resposta é `null`, que os consumidores contam (`sem_canal`) em vez de calar.
 * Qualquer OUTRO erro sobe: falha de banco não é recusa de negócio.
 */
export async function fronteiraDoEnrollment(
  admin: SupabaseClient,
  entrada: { organization_id: string; contact_id: string; event_id?: string | null },
): Promise<ServiceBoundary | null> {
  if (entrada.event_id) {
    const doEvento = await serviceForEvent(
      admin,
      entrada.organization_id,
      entrada.event_id,
      entrada.contact_id,
    );
    if (doEvento) return doEvento;
  }
  try {
    return await beginServiceAtOrigin(admin, entrada.organization_id, entrada.contact_id);
  } catch (erro) {
    if (ehSemCanalDeAtendimento(erro)) return null;
    throw erro;
  }
}
