/**
 * A CONFIRMAÇÃO DO PAGAMENTO PELO AVISO DO GATEWAY (issue #4058, fatia 2).
 *
 * ─── A ordem, e por que ela vale dinheiro ───────────────────────────────────
 *
 * 1. O módulo `link_de_pagamento` precisa estar instalado (ADR-0002); sem ele a
 *    rota responde 404.
 * 2. O aviso é localizado pelo id da cobrança NO PROVEDOR (a linha em
 *    `cobrancas_avulsas`, que é UMA só).
 * 3. A assinatura/segredo da CONTA DA PRÓPRIA ORGANIZAÇÃO é conferida.
 * 4. A cobrança é RELIDA no gateway (`consultarCobrancaNoGateway`) — o aviso
 *    não é prova de pagamento (decisão do mantenedor no #4093).
 * 5. Só então o compare-and-set marca `cobrancas_avulsas` como `paga`, grava
 *    quanto foi pago e anexa o comprovante em `pagamento_comprovantes`.
 *
 * Idempotente: reentrega de aviso de cobrança já paga devolve `ja_pago` sem
 * tocar em nada. Valor menor que o cobrado NÃO confirma (fica pendente para a
 * próxima fatia tratar "a menor"/"a conferir"); valor maior confirma.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";

import {
  assinaturaDoAvisoValida,
  eventoPodeConfirmar,
  identificarAviso,
} from "./aviso-do-gateway";
import {
  consultarCobrancaNoGateway,
  type ResultadoDaConsultaNoGateway,
} from "./gateway-do-cliente";
import { gatewayDaOrganizacao, type GatewayEfetivo, type ResultadoDoGateway } from "./gateway-da-organizacao";
import { linkDePagamentoInstalado } from "./modulo";
import type { ProvedorDePagamento } from "./vocabulario";

export interface CobrancaDoAviso {
  id: string;
  organization_id: string;
  estado: "pendente" | "paga" | "cancelada";
  valor_cents: number;
  provedor: string;
  provedor_cobranca_id: string | null;
  conversation_id: string | null;
  link_url: string | null;
}

export interface DependenciasDaConfirmacao {
  moduloLigado: (organizationId: string | null) => Promise<boolean>;
  buscarCobranca: (
    provedor: ProvedorDePagamento,
    provedorCobrancaId: string,
  ) => Promise<CobrancaDoAviso | null>;
  resolverGateway: (organizationId: string) => Promise<ResultadoDoGateway>;
  consultarNoGateway: (
    gateway: GatewayEfetivo,
    provedorCobrancaId: string,
  ) => Promise<ResultadoDaConsultaNoGateway>;
  marcarPaga: (
    cobrancaId: string,
    organizationId: string,
    dados: { valorPagoCents: number; pagoEm: string },
  ) => Promise<"atualizada" | "ja_paga" | "erro">;
  anexarComprovante: (dados: {
    organizationId: string;
    cobrancaId: string;
    url: string | null;
    origem: "gateway" | "manual";
  }) => Promise<void>;
  agora: () => Date;
  auditar?: (entrada: {
    organizationId: string;
    cobrancaId: string;
    provedor: ProvedorDePagamento;
    valorPagoCents: number;
    recebimentoId: string;
  }) => Promise<void>;
}

export type ResultadoDaConfirmacao =
  | {
      ok: true;
      resultado: "confirmado" | "ja_pago" | "ignorado";
      cobrancaId?: string;
      valorPagoCents?: number;
    }
  | {
      ok: false;
      codigo:
        | "modulo_desligado"
        | "aviso_invalido"
        | "assinatura_invalida"
        | "gateway_indisponivel"
        | "gateway_falhou"
        | "banco_recusou";
      status: 400 | 401 | 404 | 500 | 502;
      mensagem: string;
    };

export function dependenciasDaConfirmacao(admin: SupabaseClient): DependenciasDaConfirmacao {
  return {
    moduloLigado: () => linkDePagamentoInstalado(admin),

    async buscarCobranca(provedor, provedorCobrancaId) {
      const { data, error } = await admin
        .from("cobrancas_avulsas")
        .select(
          "id, organization_id, estado, valor_cents, provedor, provedor_cobranca_id, conversation_id, link_url",
        )
        .eq("provedor", provedor)
        .eq("provedor_cobranca_id", provedorCobrancaId)
        .limit(2);
      if (error) {
        logger.error("[pagamentos.confirmacao] cobrança ilegível no aviso", {
          provedor,
          codigo: error.code ?? null,
        });
        return null;
      }
      const linhas = (data ?? []) as CobrancaDoAviso[];
      // Id único no provedor pode se repetir entre tenants só por defeito de dado:
      // nesse caso NÃO se escolhe um deles no escuro.
      return linhas.length === 1 ? linhas[0]! : null;
    },

    resolverGateway: (organizationId) => gatewayDaOrganizacao(admin, organizationId),

    consultarNoGateway: (gateway, provedorCobrancaId) =>
      consultarCobrancaNoGateway(gateway, provedorCobrancaId),

    async marcarPaga(cobrancaId, organizationId, dados) {
      const { data, error } = await admin
        .from("cobrancas_avulsas")
        .update({
          estado: "paga",
          pago_em: dados.pagoEm,
          valor_pago_cents: dados.valorPagoCents,
          updated_at: dados.pagoEm,
        })
        .eq("id", cobrancaId)
        .eq("organization_id", organizationId)
        .eq("estado", "pendente")
        .select("id");
      if (error) {
        logger.error("[pagamentos.confirmacao] pagamento não gravado", {
          organization_id: organizationId,
          cobranca_id: cobrancaId,
          codigo: error.code ?? null,
        });
        return "erro";
      }
      return Array.isArray(data) && data.length === 1 ? "atualizada" : "ja_paga";
    },

    async anexarComprovante(dados) {
      const { error } = await admin.from("pagamento_comprovantes").upsert(
        {
          organization_id: dados.organizationId,
          cobranca_id: dados.cobrancaId,
          url: dados.url,
          origem: dados.origem,
        },
        { onConflict: "cobranca_id", ignoreDuplicates: true },
      );
      if (error) {
        logger.warn("[pagamentos.confirmacao] comprovante não anexado", {
          organization_id: dados.organizationId,
          cobranca_id: dados.cobrancaId,
          codigo: error.code ?? null,
        });
      }
    },

    agora: () => new Date(),

    async auditar(entrada) {
      await audit({
        action: "pagamento.pagamento_confirmado",
        organizationId: entrada.organizationId,
        resourceType: "pagamento_cobranca",
        resourceId: entrada.cobrancaId,
        metadata: {
          provedor: entrada.provedor,
          valor_pago_cents: entrada.valorPagoCents,
          recebimento_id: entrada.recebimentoId,
        },
      });
    },
  };
}

function recusa(
  codigo: Extract<ResultadoDaConfirmacao, { ok: false }>["codigo"],
  status: 400 | 401 | 404 | 500 | 502,
  mensagem: string,
): ResultadoDaConfirmacao {
  return { ok: false, codigo, status, mensagem };
}

export async function receberAvisoDoGateway(
  admin: SupabaseClient,
  entrada: {
    provedor: ProvedorDePagamento;
    corpoCru: string;
    cabecalhos: Headers;
    requestId: string;
  },
  parciais: Partial<DependenciasDaConfirmacao> = {},
): Promise<ResultadoDaConfirmacao> {
  const deps: DependenciasDaConfirmacao = { ...dependenciasDaConfirmacao(admin), ...parciais };

  if (!(await deps.moduloLigado(null))) {
    return recusa("modulo_desligado", 404, "Not found");
  }

  const lido = identificarAviso(entrada.provedor, entrada.corpoCru);
  if (!lido.ok) return recusa("aviso_invalido", 400, "Aviso inválido.");
  const aviso = lido.aviso;

  const cobranca = await deps.buscarCobranca(entrada.provedor, aviso.provedorCobrancaId);
  if (!cobranca || cobranca.provedor !== entrada.provedor) {
    // Não confirmamos o que não conhecemos; 200 evita reentrega inútil.
    return { ok: true, resultado: "ignorado" };
  }

  if (cobranca.estado === "paga") {
    return { ok: true, resultado: "ja_pago", cobrancaId: cobranca.id };
  }
  if (cobranca.estado !== "pendente") {
    return { ok: true, resultado: "ignorado", cobrancaId: cobranca.id };
  }

  const gateway = await deps.resolverGateway(cobranca.organization_id);
  if (!gateway.ok) {
    return recusa(
      gateway.erro === "leitura_falhou" ? "gateway_indisponivel" : "assinatura_invalida",
      gateway.erro === "leitura_falhou" ? 500 : 401,
      "Gateway da organização indisponível para conferir o aviso.",
    );
  }

  if (
    !assinaturaDoAvisoValida(
      entrada.provedor,
      entrada.corpoCru,
      entrada.cabecalhos,
      gateway.gateway.webhookSecret,
      () => deps.agora().getTime(),
    )
  ) {
    logger.warn("[pagamentos.confirmacao] aviso com assinatura inválida", {
      provedor: entrada.provedor,
      organization_id: cobranca.organization_id,
      request_id: entrada.requestId,
    });
    return recusa("assinatura_invalida", 401, "Aviso não reconhecido.");
  }

  if (!eventoPodeConfirmar(entrada.provedor, aviso.tipoEvento)) {
    return { ok: true, resultado: "ignorado", cobrancaId: cobranca.id };
  }

  // ConfeRIR no gateway antes de marcar pago: o aviso sozinho não vale.
  const consulta = await deps.consultarNoGateway(gateway.gateway, aviso.provedorCobrancaId);
  if (!consulta.ok) {
    const motivo = consulta.motivo;
    return recusa(
      motivo === "gateway_fora" ? "gateway_falhou" : "gateway_indisponivel",
      502,
      "Não foi possível conferir a cobrança no gateway.",
    );
  }
  if (consulta.consulta.status !== "paga") {
    return { ok: true, resultado: "ignorado", cobrancaId: cobranca.id };
  }

  const valorPago = consulta.consulta.valorPagoCents;
  if (valorPago === null || valorPago < cobranca.valor_cents) {
    // A menor/informação incompleta não marca paga: fica para a próxima fatia
    // tratar o desfecho "a conferir" com o valor certo.
    logger.warn("[pagamentos.confirmacao] valor pago menor ou ausente — cobrança segue pendente", {
      provedor: entrada.provedor,
      organization_id: cobranca.organization_id,
      cobranca_id: cobranca.id,
      valor_cobrado_cents: cobranca.valor_cents,
      valor_pago_cents: valorPago,
    });
    return { ok: true, resultado: "ignorado", cobrancaId: cobranca.id };
  }

  const agora = deps.agora();
  const marcado = await deps.marcarPaga(cobranca.id, cobranca.organization_id, {
    valorPagoCents: valorPago,
    pagoEm: agora.toISOString(),
  });
  if (marcado === "erro") {
    return recusa("banco_recusou", 500, "Não foi possível gravar o pagamento.");
  }
  if (marcado === "ja_paga") {
    return { ok: true, resultado: "ja_pago", cobrancaId: cobranca.id };
  }

  const comprovanteUrl = consulta.consulta.comprovanteUrl ?? cobranca.link_url;
  await deps.anexarComprovante({
    organizationId: cobranca.organization_id,
    cobrancaId: cobranca.id,
    url: comprovanteUrl,
    origem: "gateway",
  });

  await deps.auditar?.({
    organizationId: cobranca.organization_id,
    cobrancaId: cobranca.id,
    provedor: entrada.provedor,
    valorPagoCents: valorPago,
    recebimentoId: cobranca.id,
  });

  logger.info("[pagamentos.confirmacao] pagamento confirmado pelo gateway da organização", {
    organization_id: cobranca.organization_id,
    cobranca_id: cobranca.id,
    provedor: entrada.provedor,
    valor_pago_cents: valorPago,
  });

  return {
    ok: true,
    resultado: "confirmado",
    cobrancaId: cobranca.id,
    valorPagoCents: valorPago,
  };
}
