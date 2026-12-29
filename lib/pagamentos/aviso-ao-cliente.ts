/**
 * "RECEBEMOS SEU PAGAMENTO" (decisão 3 do dono, desenho §10): texto fixo da
 * empresa, só depois de o dinheiro ser conferido no gateway. Sai como automação,
 * pela porta de saída de sempre, e não pela cadeia do agente: a conversa assumida
 * por uma pessoa também recebe. Nunca lança: o pagamento já está gravado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { idDaOcorrencia } from "@/lib/agendamento-mensagem/envio";
import { adiarAteAJanelaAbrir } from "@/lib/automation/janela-do-canal";
import { espacarEnvio } from "@/lib/automation/throttle";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";
import { formatCents } from "@/lib/money";

import { TEXTO_PADRAO_DO_AVISO, lerAjustes } from "./ajustes";
import type { Cobranca } from "./cobranca";
import { prepararEntrega } from "./entregar";

export async function avisarClienteDoPagamento(admin: SupabaseClient, c: Cobranca): Promise<void> {
  if (c.status !== "paga" || c.prova !== "conferido_no_gateway" || !c.conversation_id || c.contact_id === null) return;
  try {
    const ajustes = await lerAjustes(admin, c.organization_id);
    if (!ajustes.avisar_cliente) return;
    const entrega = await prepararEntrega(admin, { organizationId: c.organization_id, conversationId: c.conversation_id, userId: null });
    const canal = entrega?.channelSessionId;
    // ponytail: pago de madrugada, fora do horário do canal, fica sem aviso; guardar e mandar de manhã quando alguém pedir.
    const pulou = !entrega || !canal ? "sem_conversa" : entrega.contactId !== c.contact_id ? "conversa_de_outro_contato" : (entrega.impedimento ?? ((await adiarAteAJanelaAbrir(admin, c.organization_id, canal)) ? "fora_do_horario" : null));
    if (pulou) {
      logger.info("pagamentos.cliente_nao_avisado", { organization_id: c.organization_id, cobranca_id: c.id, motivo: pulou });
      return;
    }
    const idioma = await idiomaDoAviso(admin, c.organization_id);
    const teste = c.conta?.mode === "teste" ? `[${traduzir("Teste", idioma)}] ` : "";
    const body = teste + preencher(ajustes.texto_do_aviso || traduzir(TEXTO_PADRAO_DO_AVISO, idioma), {
      valor: formatCents(c.valor_pago_cents ?? c.valor_cents, c.moeda),
      descricao: c.descricao ?? "",
    });
    await espacarEnvio(canal!);
    await sendMessageHandler(
      admin,
      {
        organization_id: c.organization_id,
        actor: { type: "webhook_source", id: c.id },
        requestId: `pagamento-recebido:${c.id}`,
        internalMessageId: idDaOcorrencia(c.id, "pagamento-recebido"),
        envioAgendadoIdempotente: true,
      },
      { conversation_id: c.conversation_id, type: "text", body },
    );
  } catch (e) {
    logger.warn("pagamentos.aviso_ao_cliente_falhou", { organization_id: c.organization_id, cobranca_id: c.id, erro: e instanceof Error ? e.name : "desconhecido" });
  }
}
