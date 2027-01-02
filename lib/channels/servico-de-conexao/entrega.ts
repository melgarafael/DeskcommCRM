/**
 * As duas pontas da ENTREGA de um número que veio pelo serviço de conexão: apontar
 * o serviço para esta sessão (na conexão) e abrir o que ele entrega (no webhook).
 *
 * O segredo da assinatura mora em `channel_sessions.webhook_secret_encrypted`, que
 * no canal oficial é só o preenchimento de uma coluna obrigatória (a assinatura da
 * Meta usa o App Secret da instalação, não um segredo por sessão). Nenhuma coluna
 * nova: o que diz que ele vale é `meta_connection_origin`, que só o servidor grava.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  gravarDesfechoDoWebhook,
  type DesfechoDoWebhookDaSessao,
} from "@/lib/channels/meta/webhook-da-sessao";
import { ORIGEM_DO_SERVICO_DE_CONEXAO } from "@/lib/channels/meta/origem-da-conexao";
import { urlDeCallbackDaSessao } from "@/lib/channels/meta/webhook-override";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";

import { apontarEntrega, ROTULO_DO_SERVICO, type MotivoDaFalha } from "./api";
import {
  envelopeDaMeta,
  HEADER_DA_ASSINATURA,
  verificarAssinaturaDoServico,
  type VeredictoDaAssinatura,
} from "./webhook";

const POR_QUE_NAO_APONTOU: Record<MotivoDaFalha, string> = {
  chave_recusada: "a chave foi recusada",
  sem_numero: "a conta não tem número conectado",
  cobranca: "a assinatura da conta não está ativa",
  muitas_tentativas: "muitas tentativas seguidas; espere um minuto",
  numero_indisponivel: "o número não está mais na conta",
  meta_recusou: "a Meta recusou a mudança de entrega; tente de novo em um minuto",
  fora_do_ar: "o serviço não respondeu; tente de novo em instantes",
};

/**
 * Faz as mensagens do número chegarem a esta sessão. Falhar não desfaz a conexão —
 * o canal já envia —, e o motivo fica gravado para a tela, como no registro do
 * webhook na Meta. O caminho de volta é conectar de novo: a chave não fica guardada.
 */
export async function apontarEntregaParaASessao(input: {
  admin: SupabaseClient;
  organizationId: string;
  channelSessionId: string;
  webhookPathToken: string;
  base: string;
  /** A origem foi gravada? Sem ela o webhook não reconhece a entrega do serviço. */
  origemGravada: boolean;
  chave: string;
  numeroNoServico: string;
  requestId?: string;
}): Promise<DesfechoDoWebhookDaSessao> {
  const { admin, organizationId, channelSessionId } = input;
  const fechar = async (url: string | null, erro: string | null): Promise<DesfechoDoWebhookDaSessao> => {
    const desfecho = { registrado: erro === null, url, erro, em: new Date().toISOString() };
    await gravarDesfechoDoWebhook({ admin, organizationId, channelSessionId, requestId: input.requestId, desfecho });
    return desfecho;
  };

  if (!input.origemGravada) {
    // Banco sem a migration que acrescenta esta origem. Apontar a entrega agora
    // tiraria as mensagens de onde elas chegam hoje para um endereço que as recusa.
    return fechar(null, "o banco desta instalação está desatualizado; rode a atualização e conecte de novo");
  }

  const url = urlDeCallbackDaSessao(input.base, input.webhookPathToken);
  const apontada = await apontarEntrega(input.chave, input.numeroNoServico, url);
  if (!apontada.ok) return fechar(null, `${ROTULO_DO_SERVICO}: ${POR_QUE_NAO_APONTOU[apontada.motivo]}`);

  const cifrado = await encryptWebhookSecret(admin, apontada.valor);
  const { error } = cifrado
    ? await admin
        .from("channel_sessions")
        .update({ webhook_secret_encrypted: cifrado })
        .eq("organization_id", organizationId)
        .eq("id", channelSessionId)
    : { error: { message: "cifra_indisponivel" } };
  if (error) return fechar(null, "o segredo da entrega não foi gravado nesta instalação; conecte de novo");

  return fechar(url, null);
}

export function veioDoServico(headers: Headers): boolean {
  return headers.has(HEADER_DA_ASSINATURA);
}

export type EntregaAberta =
  | { ok: true; envelope: string }
  | {
      ok: false;
      motivo:
        | Exclude<VeredictoDaAssinatura, { ok: true }>["motivo"]
        | "outra_origem"
        | "banco_indisponivel"
        | "json_invalido";
    };

/**
 * Confere e desembrulha uma entrega do serviço.
 *
 * Só vale para sessão cuja origem É o serviço: num canal conectado de outro jeito a
 * coluna do segredo guarda outra coisa, e o número que trocou de porta não pode
 * continuar aceitando o segredo da porta antiga.
 */
export async function abrirEntregaDoServico(
  admin: SupabaseClient,
  sessao: { id: string; organizationId: string },
  entrega: { rawBody: string; headers: Headers },
): Promise<EntregaAberta> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("meta_connection_origin, webhook_secret_encrypted")
    .eq("organization_id", sessao.organizationId)
    .eq("id", sessao.id)
    .maybeSingle();
  if (error) return { ok: false, motivo: "banco_indisponivel" };
  const linha = data as { meta_connection_origin?: string | null; webhook_secret_encrypted?: string | null } | null;
  if (linha?.meta_connection_origin !== ORIGEM_DO_SERVICO_DE_CONEXAO) return { ok: false, motivo: "outra_origem" };

  const segredo = linha.webhook_secret_encrypted
    ? await decryptWebhookSecret(admin, linha.webhook_secret_encrypted)
    : null;
  const veredicto = verificarAssinaturaDoServico({
    rawBody: entrega.rawBody,
    header: entrega.headers.get(HEADER_DA_ASSINATURA),
    segredo,
  });
  if (!veredicto.ok) return veredicto;

  const envelope = envelopeDaMeta(entrega.rawBody);
  return envelope === null ? { ok: false, motivo: "json_invalido" } : { ok: true, envelope };
}
