import type { SupabaseClient } from "@supabase/supabase-js";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";
import type { MotivoSemRemetente } from "./remetente-do-lembrete";

export const REF_REMETENTE_LEMBRETE = "agenda_reminder_sender";
const explicacoes: Record<MotivoSemRemetente, string> = {
  remetente_ambiguo: "Há mais de um canal disponível e a reserva não indica qual usar.",
  sem_canal: "Não há canal de mensagem disponível.",
  canal_indicado_indisponivel:
    "O canal indicado está desconectado, pausado, arquivado ou não pode enviar mensagens.",
  conversa_do_compromisso_invalida:
    "A conversa da reserva não corresponde a este contato e organização, ou está sem canal.",
  // O próximo passo mora na mesma tela do canal: o modelo aprovado do tipo, que é
  // o único envio que o número aceita fora da janela (`lembrete-por-modelo.ts`).
  canal_fora_da_janela_24h:
    "O canal indicado não pode enviar texto livre fora da janela de atendimento, e o tipo não tem um modelo aprovado que sirva para o lembrete.",
  falha_ao_ler_remetente:
    "Não foi possível consultar o canal da reserva. A próxima rodada tentará novamente.",
};

/**
 * O provedor recusou o e-mail do lembrete. O degrau já foi carimbado e não volta (envio em dobro
 * é pior que não-envio), então a equipe precisa saber para avisar o cliente de outro jeito.
 */
export async function avisarFalhaDoLembretePorEmail(
  admin: SupabaseClient,
  org: string,
  compromissoId: string,
): Promise<void> {
  const idioma = await idiomaDoAviso(admin, org);
  const { error } = await admin.from("agent_inbox_items").insert({
    title: traduzir("O lembrete por e-mail não foi enviado", idioma),
    body: traduzir(
      "O serviço de e-mail recusou o envio, e este lembrete não será tentado de novo. Avise o cliente por outro meio e confira o e-mail da ficha e a configuração de envio.",
      idioma,
    ),
    organization_id: org,
    kind: "other",
    severity: "warn",
    ref_kind: REF_REMETENTE_LEMBRETE,
    ref_id: compromissoId,
    status: "open",
  });
  if (error && error.code !== "23505") {
    logger.error("[agenda-reminder] falha ao avisar do e-mail recusado", {
      organizationId: org,
      appointmentId: compromissoId,
      error: error.message,
    });
  }
}

/** Um item por reserva, inclusive com dois crons concorrentes (índice parcial). */
export async function atualizarAvisoDeRemetente(
  admin: SupabaseClient,
  org: string,
  compromissoId: string,
  motivo: MotivoSemRemetente | null,
): Promise<void> {
  try {
    const filtro = () =>
      admin
        .from("agent_inbox_items")
        .select("id")
        .eq("organization_id", org)
        .eq("ref_kind", REF_REMETENTE_LEMBRETE)
        .eq("ref_id", compromissoId)
        .eq("status", "open");
    if (!motivo) {
      const { error } = await admin
        .from("agent_inbox_items")
        .update({ status: "resolved", resolved_at: new Date().toISOString() })
        .eq("organization_id", org)
        .eq("ref_kind", REF_REMETENTE_LEMBRETE)
        .eq("ref_id", compromissoId)
        .eq("status", "open");
      if (error) throw error;
      return;
    }
    const { data, error: leitura } = await filtro().maybeSingle();
    if (leitura) throw leitura;
    // A Central mostra o texto como foi gravado: o aviso nasce no idioma da organização.
    const idioma = await idiomaDoAviso(admin, org);
    const body = preencher(
      traduzir(
        "{explicacao} O lembrete não foi enviado nem marcado como enviado. Confira a reserva na Agenda e o canal em Configurações → Tipos de agendamento. Corrigido dentro do prazo, a próxima rodada tenta enviar; avisos vencidos não são reenviados.",
        idioma,
      ),
      { explicacao: traduzir(explicacoes[motivo], idioma) },
    );
    const valores = { title: traduzir("Lembrete aguardando definição do canal", idioma), body };
    const { error } = data
      ? await admin
          .from("agent_inbox_items")
          .update(valores)
          .eq("id", data.id)
          .eq("organization_id", org)
          .eq("status", "open")
      : await admin.from("agent_inbox_items").insert({
          ...valores,
          organization_id: org,
          kind: "other",
          severity: "warn",
          ref_kind: REF_REMETENTE_LEMBRETE,
          ref_id: compromissoId,
          status: "open",
        });
    if (error && error.code !== "23505") throw error;
  } catch (error) {
    logger.error("[agenda-reminder] falha ao atualizar aviso de remetente", {
      organizationId: org,
      appointmentId: compromissoId,
      error: String(error),
    });
  }
}
