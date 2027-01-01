/**
 * Leitura do aceite do risco por QR Code e prova de que ele foi dado.
 *
 * Fala com `platform_config` por um cliente Supabase recebido de fora (o admin
 * client de quem chama). A leitura NUNCA lança: chave ausente responde
 * "desligado", que é o padrão da instalação e mantém o fluxo antigo. Banco fora
 * responde `lida: false` e vai para o log: as rotas que portam o pareamento
 * fecham (503), porque a política registra consentimento e "não sei se exige"
 * não pode virar "não exige". Quem só renderiza a tela segue com o desligado.
 */
import { createHash } from "node:crypto";

import type { AuditAction } from "@/lib/audit/actions";
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import {
  CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
  CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR,
  TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR,
  type AceiteDoRiscoNoQrNaTela,
} from "./aceite-do-risco-no-qr";

export type { AceiteDoRiscoNoQrNaTela };

/** O que a tela recebe, mais se `platform_config` respondeu de fato. */
export interface ConfiguracaoDoAceiteDoRiscoNoQr extends AceiteDoRiscoNoQrNaTela {
  /** `false`: a leitura falhou e a exigência é desconhecida — quem porta o pareamento fecha. */
  readonly lida: boolean;
}

/** Versão do texto aceito: o hash entra no metadata da auditoria e na conferência da trava. */
export function hashDoTextoDoAceite(texto: string): string {
  return createHash("sha256").update(texto).digest("hex");
}

function configuracaoNaoLida(causa: unknown): ConfiguracaoDoAceiteDoRiscoNoQr {
  logger.error("aceite do risco no QR: platform_config não pôde ser lida", {
    erro:
      causa && typeof causa === "object" && "message" in causa
        ? String(causa.message)
        : String(causa),
  });
  return {
    exigir: false,
    texto: TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR,
    textoHash: hashDoTextoDoAceite(TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR),
    lida: false,
  };
}

/**
 * Lê as duas chaves da instalação. Só `ligado` (sem diferenciar caixa) exige o
 * aceite; qualquer outro valor ou linha ausente mantém desligado, como as demais
 * flags opcionais. Erro de banco devolve `lida: false` (ver o cabeçalho).
 */
export async function lerConfiguracaoDoAceiteDoRiscoNoQr(
  db: SupabaseClient,
): Promise<ConfiguracaoDoAceiteDoRiscoNoQr> {
  try {
    const { data, error } = await db
      .from("platform_config")
      .select("chave, valor")
      .in("chave", [CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR, CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR]);
    if (error || !Array.isArray(data)) return configuracaoNaoLida(error ?? "resposta sem linhas");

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
      lida: true,
    };
  } catch (erro) {
    return configuracaoNaoLida(erro);
  }
}

/**
 * Identidade da auditoria do aceite na chamada de voz (#6386). O pareamento de
 * voz também vincula um segundo aparelho ao mesmo número e corre o mesmo risco,
 * então entra na mesma exigência. Como a aceitação acontece ANTES de a sessão
 * de voz existir (o primeiro pareamento ainda vai criá-la), o recurso é a
 * organização — não um `channel_session.id` que pode não existir ainda.
 */
export const ACEITE_DO_RISCO_NO_QR_DA_VOZ = {
  action: "voice.qr_risk_accepted",
  resourceType: "organization",
} as const;

/**
 * Existe aceite GRAVADO para esta pessoa, nesta organização e neste texto?
 * É a prova que as rotas do QR e do código de pareamento exigem.
 *
 * A consulta é na própria `api_audit_log` (append-only), a mesma fonte que o
 * painel de auditoria mostra. Falha de leitura responde "não" — a trava fecha,
 * nunca abre.
 *
 * O molde de canal (default) procura `channel.qr_risk_accepted` no
 * `resource_type` `channel_session` e no `resource_id` da sessão. Chamadas
 * existentes seguem intactas; a voz passa `action`, `resourceType` e
 * `resourceId` próprios (e a mesma régua de ator + organização + hash).
 */
export async function aceiteDoRiscoRegistrado(
  db: SupabaseClient,
  parametros: {
    organizationId: string;
    actorUserId: string;
    /** Sessão de canal (molde default: `channel.qr_risk_accepted`). */
    sessaoId?: string;
    textoHash: string;
    /** Sobrescreve a ação auditada; default `channel.qr_risk_accepted`. */
    action?: AuditAction;
    /** Sobrescreve o tipo do recurso; default `channel_session`. */
    resourceType?: string;
    /** Sobrescreve o id do recurso; default `sessaoId`. */
    resourceId?: string;
  },
): Promise<boolean> {
  const resourceId = parametros.resourceId ?? parametros.sessaoId;
  if (!resourceId) return false;
  try {
    const { data, error } = await db
      .from("api_audit_log")
      .select("id")
      .eq("action", parametros.action ?? "channel.qr_risk_accepted")
      .eq("actor_user_id", parametros.actorUserId)
      .eq("organization_id", parametros.organizationId)
      .eq("resource_type", parametros.resourceType ?? "channel_session")
      .eq("resource_id", resourceId)
      .contains("metadata", { texto_hash: parametros.textoHash })
      .limit(1);
    if (error) return false;
    return Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}
