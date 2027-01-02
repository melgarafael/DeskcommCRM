/**
 * Adapter do provedor HOSPEDADO de QR Code (#4917, fatia F1).
 *
 * Mesmo contrato dos adapters locais: resolve o destinatário pelo telefone,
 * envia texto, responde saúde da conexão e pede QR/desconexão. A diferença é
 * onde a instância roda — fora da VPS, cuidada pelo provedor —, e nada aqui
 * decide janela, cap, horário ou retry (isso é da cadeia `before_send`).
 *
 * Fatia F1 só TEXTO. Mídia, grupo, edição e reação ficam para as próximas
 * fatias; a matriz de capabilities já declara essas ausências para a tela
 * esconder o gesto. A credencial é da ORGANIZAÇÃO, cifrada na sessão (como no
 * Datafy e no SMS) — não há token de ambiente. Com `UAZAPI_ENABLED` desligado,
 * nenhum método toca na rede.
 */
import { createAdminClient } from "@/lib/supabase/admin";

import { toE164Digits } from "./meta-cloud";
import type {
  ChannelAdapter,
  ChannelHealth,
  ChannelQrConnectResult,
  ChannelTenantScope,
  OutboundEnvelope,
  RecipientInput,
} from "../types";
import {
  conectarQrUazapi,
  desconectarInstanciaUazapi,
  enviarTextoUazapi,
  estadoDaInstanciaUazapi,
  mapearStatusUazapi,
  UazapiRecusado,
} from "../uazapi/client";
import { canalUazapiLigado, resolveUazapiCreds } from "../uazapi/credentials";

const CODES = {
  notConfigured: "uazapi_not_configured",
  sendFailed: "uazapi_error",
  unknownError: "uazapi_unknown",
  throttled: "uazapi_throttled",
} as const;

async function credsDaSessao(input: ChannelTenantScope & { sessionRef: string }) {
  return resolveUazapiCreds(createAdminClient(), {
    organizationId: input.organizationId,
    sessionRef: input.sessionRef,
  });
}

export const uazapiAdapter: ChannelAdapter = {
  provider: "uazapi",

  resolveRecipient(input: RecipientInput): string | null {
    // Grupo está fora da F1 (`groups: "none"`): não mandar para uma conversa
    // que o produto ainda não atende.
    if (input.isGroup) return null;
    if (!input.phoneNumber) return null;
    const digitos = toE164Digits(input.phoneNumber);
    return digitos.length > 0 ? digitos : null;
  },

  /** Módulo da instalação: desligado, o canal não existe (credencial é por sessão). */
  isConfigured(): boolean {
    return canalUazapiLigado();
  },

  async send(envelope: OutboundEnvelope): Promise<{ externalId: string | null }> {
    if (!canalUazapiLigado()) {
      throw new Error(
        `${CODES.notConfigured}: o canal está desligado nesta instalação (UAZAPI_ENABLED).`,
      );
    }
    if (envelope.kind !== "text") {
      throw new Error(`${CODES.sendFailed}: este canal ainda não envia ${envelope.kind} (só texto na F1, #4917).`);
    }
    const texto = envelope.body ?? "";
    if (texto.trim().length === 0) {
      throw new Error(`${CODES.sendFailed}: mensagem de texto sem corpo.`);
    }
    const numero = toE164Digits(envelope.to);
    if (numero.length === 0) {
      throw new Error(`${CODES.sendFailed}: destinatário sem telefone válido.`);
    }

    const creds = await credsDaSessao(envelope);
    if (!creds) {
      throw new Error(`${CODES.notConfigured}: nenhuma credencial gravada para esta sessão.`);
    }

    await envelope.beforeSend?.();

    try {
      const enviado = await enviarTextoUazapi(creds, { numero, texto });
      return { externalId: enviado.id };
    } catch (err) {
      if (err instanceof UazapiRecusado) {
        if (err.motivo === "desacelerar") throw new Error(`${CODES.throttled}: ${err.message}`);
        if (err.motivo === "credencial") {
          throw new Error(`${CODES.notConfigured}: credencial recusada pelo provedor; reconecte em Conexões.`);
        }
        throw new Error(`${CODES.sendFailed}: ${err.message}`);
      }
      const detalhe = err instanceof Error ? err.message : "erro_desconhecido";
      throw new Error(`${CODES.unknownError}: ${detalhe}`.slice(0, 300));
    }
  },

  async checkHealth(input: ChannelTenantScope & { sessionRef: string }): Promise<ChannelHealth> {
    if (!canalUazapiLigado()) {
      return { reachable: false, status: null, detail: "canal_desligado_na_instalacao" };
    }
    const creds = await credsDaSessao(input);
    if (!creds) return { reachable: false, status: null, detail: "sem_credencial_para_a_sessao" };

    const r = await estadoDaInstanciaUazapi(creds);
    if (!r.ok) {
      if (r.motivo === "credencial") return { reachable: true, status: "FAILED", detail: r.detalhe };
      return { reachable: false, status: null, detail: r.detalhe };
    }
    const status = mapearStatusUazapi(r.status);
    return { reachable: true, status, detail: status ? null : "status_desconhecido" };
  },

  async connectQr(
    input: ChannelTenantScope & { sessionRef: string; phoneNumber?: string | null },
  ): Promise<ChannelQrConnectResult> {
    if (!canalUazapiLigado()) {
      throw new Error(
        `${CODES.notConfigured}: o canal está desligado nesta instalação (UAZAPI_ENABLED).`,
      );
    }
    const creds = await credsDaSessao(input);
    if (!creds) {
      throw new Error(`${CODES.notConfigured}: nenhuma credencial gravada para esta sessão.`);
    }
    try {
      const r = await conectarQrUazapi(creds, { telefone: input.phoneNumber ?? null });
      return {
        qr: r.qr,
        pairCode: r.pairCode,
        status: mapearStatusUazapi(r.status) ?? r.status,
        detail: r.detail,
      };
    } catch (err) {
      if (err instanceof UazapiRecusado) {
        if (err.motivo === "credencial") {
          throw new Error(`${CODES.notConfigured}: credencial recusada pelo provedor; reconecte em Conexões.`);
        }
        throw new Error(`${CODES.sendFailed}: ${err.message}`);
      }
      const detalhe = err instanceof Error ? err.message : "erro_desconhecido";
      throw new Error(`${CODES.unknownError}: ${detalhe}`.slice(0, 300));
    }
  },

  async disconnectSession(input: ChannelTenantScope & { sessionRef: string }): Promise<void> {
    if (!canalUazapiLigado()) {
      throw new Error(
        `${CODES.notConfigured}: o canal está desligado nesta instalação (UAZAPI_ENABLED).`,
      );
    }
    const creds = await credsDaSessao(input);
    if (!creds) {
      throw new Error(`${CODES.notConfigured}: nenhuma credencial gravada para esta sessão.`);
    }
    try {
      await desconectarInstanciaUazapi(creds);
    } catch (err) {
      if (err instanceof UazapiRecusado && err.motivo === "credencial") {
        throw new Error(`${CODES.notConfigured}: credencial recusada pelo provedor; reconecte em Conexões.`);
      }
      const detalhe = err instanceof Error ? err.message : "erro_desconhecido";
      throw new Error(`${CODES.unknownError}: ${detalhe}`.slice(0, 300));
    }
  },

  codes: CODES,
};
