/**
 * Aviso de janela de manutenção perdida (#5562).
 *
 * O texto é montado aqui (puro) e a entrega reusa o caminho que o Deskcomm já
 * usa para avisos no WhatsApp (`criarTransporteDoAviso`), respeitando as
 * capacidades e restrições do provedor do canal escolhido. Nesta fatia o canal
 * e o destino vêm do `.env` (`SYSTEM_UPDATE_WHATSAPP_CHANNEL_ID` e
 * `SYSTEM_UPDATE_WHATSAPP_TO`); a escolha pela tela fica para depois.
 */
import { canalDesativado } from "@/lib/channels/desativado";
import { capabilitiesOf, type ChannelProvider } from "@/lib/channels/capabilities";
import { logger } from "@/lib/logger";
import type { CanalDoAviso } from "@/lib/escalacao/aviso-ao-suporte";
import { textoDoMotivoDeEspera } from "@/lib/system/espera-de-atualizacao";

export interface EntradaDoAviso {
  /** Nome da marca da instalação (`marcaDaSaida(null).nome`): o aviso nunca fixa o produto. */
  marca: string;
  versao: string;
  janela: string;
  motivo: string;
  proxima?: string;
}

export function montarMensagemDeJanelaPerdida(entrada: EntradaDoAviso): string {
  const linhas = [
    `${entrada.marca} — atualização não executada na janela de manutenção`,
    entrada.versao ? `Versão pendente: ${entrada.versao}` : "",
    `Motivo: ${textoDoMotivoDeEspera(entrada.motivo)}`,
    entrada.janela ? `Janela configurada: ${entrada.janela}` : "",
    entrada.proxima ? `Próxima oportunidade: ${entrada.proxima}` : "",
    "Veja os detalhes em Configurações → Atualização.",
  ];
  return linhas.filter(Boolean).join("\n");
}

export type StatusDoAviso = "enviado" | "nao_configurado" | "recusado" | "falhou";

export interface ResultadoDoAviso {
  status: StatusDoAviso;
  motivo: string;
}

const E164 = /^\+[1-9]\d{7,14}$/;

export async function enviarAvisoDeJanelaPerdidaNoWhatsapp(
  admin: ReturnType<typeof import("@/lib/supabase/admin").createAdminClient>,
  entrada: { canalId?: string | null; destino?: string | null; mensagem: string },
): Promise<ResultadoDoAviso> {
  const canalId = (entrada.canalId ?? "").trim();
  const destino = (entrada.destino ?? "").trim();
  if (!canalId || !destino) {
    return {
      status: "nao_configurado",
      motivo: "defina SYSTEM_UPDATE_WHATSAPP_CHANNEL_ID e SYSTEM_UPDATE_WHATSAPP_TO",
    };
  }
  if (!E164.test(destino)) {
    return { status: "recusado", motivo: "destino_fora_do_padrao_e164" };
  }

  const { data, error } = await admin
    .from("channel_sessions")
    .select("id, organization_id, status, archived_at, provider, metadata")
    .eq("id", canalId)
    .maybeSingle();
  if (error) {
    return { status: "falhou", motivo: `leitura_do_canal:${error.message}` };
  }
  if (!data) return { status: "recusado", motivo: "canal_nao_encontrado" };

  const linha = data as {
    id: string;
    organization_id: string;
    status: string;
    archived_at: string | null;
    provider: string | null;
    metadata: unknown;
  };
  let capacidades: ReturnType<typeof capabilitiesOf>;
  try {
    capacidades = capabilitiesOf((linha.provider ?? "") as ChannelProvider);
  } catch {
    return { status: "recusado", motivo: "canal_provedor_desconhecido" };
  }
  const canal: CanalDoAviso = {
    id: linha.id,
    status: linha.status,
    archived_at: linha.archived_at,
    aceitaMensagemLivre: capacidades.freeformOutsideWindow,
    desativado: canalDesativado(linha.metadata),
  };
  if (canal.archived_at) return { status: "recusado", motivo: "canal_arquivado" };
  if (canal.desativado) return { status: "recusado", motivo: "canal_desativado" };
  if (!canal.aceitaMensagemLivre) {
    return { status: "recusado", motivo: "canal_nao_aceita_texto_livre" };
  }
  if (canal.status !== "WORKING") {
    return { status: "recusado", motivo: `canal_${canal.status.toLowerCase()}` };
  }

  try {
    const { criarTransporteDoAviso } = await import("@/lib/escalacao/aviso-ao-suporte.handler");
    const transporte = await criarTransporteDoAviso(admin);
    if (!(await transporte.configurado(linha.organization_id, canal))) {
      return { status: "falhou", motivo: "transporte_nao_configurado" };
    }
    const to = await transporte.resolveDestino(linha.organization_id, canal, destino);
    if (!to) return { status: "recusado", motivo: "destino_invalido_para_o_canal" };
    await transporte.envia(linha.organization_id, canal, to, entrada.mensagem);
    return { status: "enviado", motivo: "ok" };
  } catch (err) {
    const motivo = err instanceof Error ? err.message : String(err);
    logger.warn("[system/update] aviso de janela perdida não foi enviado", {
      canalId,
      motivo,
    });
    return { status: "falhou", motivo: `envio:${motivo}` };
  }
}
