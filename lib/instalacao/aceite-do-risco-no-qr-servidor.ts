/**
 * Leitura do aceite do risco por QR Code e prova de que ele foi dado.
 *
 * Fala com `platform_config` por um cliente Supabase recebido de fora (o admin
 * client de quem chama). A leitura NUNCA lança: banco fora ou chave ausente
 * responde "desligado", que é o padrão da instalação e mantém o fluxo antigo.
 */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
  CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR,
  TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR,
  type AceiteDoRiscoNoQrNaTela,
} from "./aceite-do-risco-no-qr";

export type { AceiteDoRiscoNoQrNaTela };

/** Versão do texto aceito: o hash entra no metadata da auditoria e na conferência da trava. */
export function hashDoTextoDoAceite(texto: string): string {
  return createHash("sha256").update(texto).digest("hex");
}

function configuracaoDesligada(): AceiteDoRiscoNoQrNaTela {
  return {
    exigir: false,
    texto: TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR,
    textoHash: hashDoTextoDoAceite(TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR),
  };
}

/**
 * Lê as duas chaves da instalação. Só `ligado` (sem diferenciar caixa) exige o
 * aceite; qualquer outro valor, linha ausente ou erro de banco mantém desligado,
 * como as demais flags opcionais.
 */
export async function lerConfiguracaoDoAceiteDoRiscoNoQr(
  db: SupabaseClient,
): Promise<AceiteDoRiscoNoQrNaTela> {
  try {
    const { data, error } = await db
      .from("platform_config")
      .select("chave, valor")
      .in("chave", [CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR, CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR]);
    if (error || !Array.isArray(data)) return configuracaoDesligada();

    const linhas = data as Array<{ chave?: string | null; valor?: string | null }>;
    const valorDaExigencia =
      linhas.find((linha) => linha.chave === CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR)?.valor ?? "";
    const valorDoTexto =
      linhas.find((linha) => linha.chave === CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR)?.valor ?? "";
    const texto = valorDoTexto.trim() || TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR;

    return {
      exigir: valorDaExigencia.trim().toLowerCase() === "ligado",
      texto,
      textoHash: hashDoTextoDoAceite(texto),
    };
  } catch {
    return configuracaoDesligada();
  }
}

/**
 * Existe aceite GRAVADO para esta pessoa, nesta organização, nesta sessão e
 * neste texto? É a prova que as rotas do QR e do código de pareamento exigem.
 *
 * A consulta é na própria `api_audit_log` (append-only), a mesma fonte que o
 * painel de auditoria mostra. Falha de leitura responde "não" — a trava fecha,
 * nunca abre.
 */
export async function aceiteDoRiscoRegistrado(
  db: SupabaseClient,
  parametros: {
    organizationId: string;
    actorUserId: string;
    sessaoId: string;
    textoHash: string;
  },
): Promise<boolean> {
  try {
    const { data, error } = await db
      .from("api_audit_log")
      .select("id")
      .eq("action", "channel.qr_risk_accepted")
      .eq("actor_user_id", parametros.actorUserId)
      .eq("organization_id", parametros.organizationId)
      .eq("resource_type", "channel_session")
      .eq("resource_id", parametros.sessaoId)
      .contains("metadata", { texto_hash: parametros.textoHash })
      .limit(1);
    if (error) return false;
    return Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}
