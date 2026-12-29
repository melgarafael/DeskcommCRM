/**
 * O ENVIO DO AVISO DE QUEM VAI ATENDER (#7065). A configuração mora em
 * `aviso-de-quem-atende.ts`.
 *
 * ─── Quem chama, e quem não chama ───────────────────────────────────────────
 *
 * As duas rotas em que uma PESSOA decide na tela: `/claim` e `/transfer`. Ficam
 * de fora, de propósito:
 *   • assumir por ter respondido (`assumirConversaAposEnvio`): o cliente já está
 *     falando com a pessoa, e o aviso chegaria depois da resposta;
 *   • iniciar a conversa pela ficha do contato: quem fala primeiro é a empresa;
 *   • o rodízio automático: ninguém confirmou ainda que está atendendo.
 *
 * ─── Uma vez por atendente em cada atendimento ──────────────────────────────
 *
 * O id da mensagem é DERIVADO de conversa + atendente + início do atendimento.
 * Quem desempata é a chave primária de `messages`, e não uma consulta antes do
 * envio: dois cliques juntos geram o mesmo id, o segundo INSERT leva 23505 e o
 * envio devolve a linha que já existe sem falar com o canal
 * (`envioAgendadoIdempotente`).
 *
 * ─── Só para quem está esperando, e o horário só na transferência ──────────
 *
 * Duas guardas, as mesmas da mensagem de encerramento e do aviso de escalação
 * (`lib/ai/handoff/aviso-ao-lead.ts`):
 *   • em TODO canal e nos dois caminhos, o cliente escreveu nas últimas 24 h.
 *     Sem isto, no WhatsApp por QR (que não tem janela regulatória) a frase
 *     iria a quem escreveu há semanas;
 *   • SÓ na transferência, o horário de envio do número (`adiarAteAJanelaAbrir`).
 *     Quem recebe a conversa pode nem estar presente; fora do horário o aviso é
 *     DESCARTADO, não adiado: "fulano vai te atender" na manhã seguinte já não
 *     diz nada. No Assumir não vale: quem clicou está atendendo agora, e a
 *     resposta manual dela sai a qualquer hora. É a guarda 4 do aviso de
 *     escalação, que só segura quem está fora de turno.
 *
 * ─── Nunca lança ────────────────────────────────────────────────────────────
 *
 * Roda depois de a conversa já ter mudado de dono. Janela de 24 h fechada,
 * contato bloqueado, canal fora do ar: o aviso não sai, o motivo vai para o log,
 * e assumir continua valendo.
 */
import { after } from "next/server";

import { uuidV5 } from "@/lib/automation/actions/call-webhook";
import { adiarAteAJanelaAbrir } from "@/lib/automation/janela-do-canal";
import { canalAceitaTextoLivreAgora } from "@/lib/channels/janela";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";

import { avisoDeQuemAtende, CHAVE_DO_AVISO, textoDoAviso } from "./aviso-de-quem-atende";

/** Namespace fixo dos ids derivados. Trocar este valor faria avisos repetirem. */
const NAMESPACE_DO_AVISO = "5b0c7a0e-6a53-4c5e-9a53-7065a7e4d1c2";

/** Os status em que não há atendimento em curso para anunciar. */
const STATUS_ENCERRADOS: readonly string[] = ["closed", "resolved", "archived"];

/** Depois disto sem mensagem do cliente, ninguém está esperando o aviso. */
const HORAS_DESDE_O_CLIENTE = 24;

export interface PedidoDeAviso {
  /** Sempre da sessão validada pela rota, nunca do corpo do pedido. */
  organizationId: string;
  conversationId: string;
  /** Quem passou a atender. */
  atendenteId: string;
  requestId: string;
  /** Qual rota pediu: o horário do número só vale na transferência. */
  origem: "assumir" | "transferir";
  /** Só para teste determinístico; a produção usa o relógio. */
  agora?: Date;
}

interface ConversaDoAviso {
  status: string;
  is_group: boolean | null;
  assigned_to_user_id: string | null;
  last_inbound_at: string | null;
  service_started_at: string | null;
  channel_session_id: string | null;
  channel_sessions: { provider: string | null } | null;
}

/** Envia o aviso, se couber. Devolve o desfecho nomeado; nunca lança. */
export async function avisarQuemAtende(p: PedidoDeAviso): Promise<{ enviado: boolean; motivo: string }> {
  const desfecho = (enviado: boolean, motivo: string) => {
    if (motivo !== "desligado") {
      logger.info("[aviso-de-quem-atende] desfecho", {
        organization_id: p.organizationId,
        conversation_id: p.conversationId,
        enviado,
        motivo,
      });
    }
    return { enviado, motivo };
  };

  try {
    const admin = createAdminClient();
    const { data: org, error: erroDaOrg } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", p.organizationId)
      .maybeSingle();
    if (erroDaOrg) throw new Error(erroDaOrg.message);
    const aviso = avisoDeQuemAtende((org as { settings?: unknown } | null)?.settings);
    if (!aviso?.ativo) return desfecho(false, "desligado");

    const { data, error } = await admin
      .from("conversations")
      .select("status, is_group, assigned_to_user_id, last_inbound_at, service_started_at, channel_session_id, channel_sessions:channel_session_id(provider)")
      .eq("organization_id", p.organizationId)
      .eq("id", p.conversationId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const conversa = data as unknown as ConversaDoAviso | null;
    if (!conversa) return desfecho(false, "conversa_nao_encontrada");
    if (conversa.is_group) return desfecho(false, "grupo");
    if (STATUS_ENCERRADOS.includes(conversa.status)) return desfecho(false, "conversa_encerrada");
    if (!conversa.last_inbound_at) return desfecho(false, "cliente_nunca_escreveu");
    const agora = p.agora ?? new Date();
    // O envio só recusa a janela fechada para token e agente de IA. Sem esta
    // conferência, o texto iria à plataforma, voltaria `failed` e a espera do
    // cliente na Fila seria encerrada sem ele ter recebido nada.
    if (
      !canalAceitaTextoLivreAgora(
        conversa.channel_sessions?.provider,
        conversa.last_inbound_at,
        agora,
      )
    ) {
      return desfecho(false, "janela_fechada");
    }
    // `NaN` (data ilegível) também cai aqui: a comparação é falsa.
    const desdeOCliente = agora.getTime() - Date.parse(conversa.last_inbound_at);
    if (!(desdeOCliente <= HORAS_DESDE_O_CLIENTE * 60 * 60 * 1000)) {
      return desfecho(false, "cliente_sem_mensagem_recente");
    }
    // Outra troca de dono pode ter vencido entre o clique e esta leitura.
    if (conversa.assigned_to_user_id !== p.atendenteId) return desfecho(false, "outro_dono");
    if (
      p.origem === "transferir" &&
      conversa.channel_session_id &&
      (await adiarAteAJanelaAbrir(admin, p.organizationId, conversa.channel_session_id, agora)) !== null
    ) {
      return desfecho(false, "fora_do_horario_de_envio");
    }

    const nome = (await nomesDosAtendentes(p.organizationId, [p.atendenteId])).get(p.atendenteId)?.trim();
    if (!nome) return desfecho(false, "atendente_sem_nome");

    const { sendMessageHandler } = await import("@/app/api/v1/messages/_handler");
    const mensagem = await sendMessageHandler(
      admin,
      {
        organization_id: p.organizationId,
        actor: { type: "webhook_source", id: "aviso-de-quem-atende" },
        requestId: p.requestId,
        internalMessageId: uuidV5(
          [p.organizationId, p.conversationId, p.atendenteId, conversa.service_started_at ?? ""].join(":"),
          NAMESPACE_DO_AVISO,
        ),
        envioAgendadoIdempotente: true,
      },
      {
        conversation_id: p.conversationId,
        type: "text",
        body: textoDoAviso(aviso.texto, nome),
        metadata: { [CHAVE_DO_AVISO]: true },
      },
    );
    // O envio não lança quando o canal recusa: devolve a linha `failed`.
    const status = (mensagem as { status?: string | null } | null)?.status;
    return desfecho(status !== "failed", status === "failed" ? "canal_recusou" : "enviado");
  } catch (erro) {
    logger.warn("[aviso-de-quem-atende] aviso não enviado", {
      organization_id: p.organizationId,
      conversation_id: p.conversationId,
      detail: erro instanceof Error ? erro.message.slice(0, 160) : "desconhecido",
    });
    return { enviado: false, motivo: "erro" };
  }
}

/**
 * Agenda o aviso para DEPOIS da resposta da rota: quem clicou em Assumir não
 * espera o canal. Agendar também não lança.
 */
export function agendarAvisoDeQuemAtende(p: PedidoDeAviso): void {
  try {
    after(() => avisarQuemAtende(p));
  } catch (erro) {
    logger.warn("[aviso-de-quem-atende] não agendado", {
      conversation_id: p.conversationId,
      detail: erro instanceof Error ? erro.message.slice(0, 160) : "desconhecido",
    });
  }
}
