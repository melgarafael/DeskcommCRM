/**
 * POST /api/v1/channels/official/connection-service — a terceira porta do canal
 * oficial: o número conectado num serviço que é Tech Provider da Meta.
 *
 * A empresa conecta o número lá (o que inclui manter o app WhatsApp Business no
 * celular) e cola aqui a chave da conta DELA. Dois passos, a mesma rota:
 *
 * - `listar`: os números da conta, para escolher;
 * - `conectar`: busca a credencial da Meta do número, grava o canal pelo MESMO caminho
 *   das outras portas (`gravarCanalOficial`) e aponta a entrega dele para cá.
 *
 * O resultado é o canal oficial de sempre: o envio vai direto à Meta. A chave não é
 * gravada — ver `lib/channels/servico-de-conexao/api.ts`.
 *
 * Módulo opcional `conexao_por_servico`, desligado de fábrica: desligado, 404.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { gravarCanalOficial } from "@/lib/channels/meta/gravar-canal-oficial";
import { ORIGEM_DO_SERVICO_DE_CONEXAO } from "@/lib/channels/meta/origem-da-conexao";
import {
  buscarCredencial,
  chaveDoServicoSchema,
  destinoAtual,
  listarNumeros,
  type MotivoDaFalha,
} from "@/lib/channels/servico-de-conexao/api";
import { apontarEntregaParaASessao } from "@/lib/channels/servico-de-conexao/entrega";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { basePublicaDoWebhookMeta } from "@/lib/webhooks/url-publica";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const entradaSchema = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("listar"), chave: chaveDoServicoSchema }),
  z.object({
    acao: z.literal("conectar"),
    chave: chaveDoServicoSchema,
    numero: z.string().min(1).max(100),
    /** A pessoa já viu que o número entrega em outro sistema e quer trazê-lo para cá. */
    substituir_entrega: z.boolean().default(false),
  }),
]);

/** O que dizer de cada falha do serviço: sempre o que a pessoa faz em seguida. */
function falhaDoServico(
  motivo: MotivoDaFalha,
  t: (texto: string) => string,
): { codigo: string; status: number; texto: string } {
  switch (motivo) {
    case "chave_recusada":
      return {
        codigo: "invalid_request",
        status: 422,
        texto: t("O serviço recusou esta chave. Copie de novo a chave da sua conta e tente outra vez."),
      };
    case "sem_numero":
      return {
        codigo: "invalid_request",
        status: 422,
        texto: t("Esta conta ainda não tem número conectado. Conecte o número no serviço e volte aqui."),
      };
    case "cobranca":
      return {
        codigo: "invalid_request",
        status: 422,
        texto: t("A assinatura desta conta não está ativa no serviço. Regularize por lá e tente de novo."),
      };
    case "muitas_tentativas":
      return {
        codigo: "rate_limited",
        status: 429,
        texto: t("Foram muitas tentativas seguidas. Espere um minuto e tente de novo."),
      };
    case "numero_indisponivel":
      return {
        codigo: "invalid_request",
        status: 422,
        texto: t("Este número não está mais na conta. Busque os números de novo."),
      };
    case "meta_recusou":
      return {
        codigo: "upstream_unavailable",
        status: 502,
        texto: t("O serviço não conseguiu falar com a Meta agora. Tente de novo em um minuto."),
      };
    case "fora_do_ar":
      return {
        codigo: "upstream_unavailable",
        status: 502,
        texto: t("O serviço de conexão não respondeu. A chave pode estar certa: tente de novo em instantes."),
      };
  }
}

/** Só o endereço do servidor: o caminho pode carregar um segredo de outro sistema. */
function servidorDe(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 60);
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_official" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  if (!(await moduloLigado(createAdminClient(), "conexao_por_servico", orgId))) {
    return fail("not_found", "Not found", 404, { requestId });
  }

  const recusar = (motivo: MotivoDaFalha) => {
    const { codigo, status, texto } = falhaDoServico(motivo, t);
    return fail(codigo, texto, status, { requestId });
  };

  const parsed = entradaSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_request", t("Cole a chave inteira, como o serviço a mostrou: ela começa com ec_live_."), 422, {
      requestId,
    });
  }
  const entrada = parsed.data;

  if (entrada.acao === "listar") {
    const numeros = await listarNumeros(entrada.chave);
    return numeros.ok ? ok({ numeros: numeros.valor }, { requestId }) : recusar(numeros.motivo);
  }

  const { chave, numero } = entrada;
  const credencial = await buscarCredencial(chave, numero);
  if (!credencial.ok) return recusar(credencial.motivo);
  if (!credencial.valor) {
    return fail(
      "invalid_request",
      t("O serviço ainda não tem o acesso deste número. Conecte o número de novo por lá e volte aqui."),
      422,
      { requestId },
    );
  }

  // Um número entrega num endereço só. Se já é o de outro sistema, conectar aqui
  // tiraria as mensagens de lá sem ninguém ter pedido: a pessoa confirma antes.
  const destino = await destinoAtual(chave, numero);
  if (!destino.ok) return recusar(destino.motivo);
  const nossa = `${basePublicaDoWebhookMeta(req)}/api/v1/webhooks/`;
  if (destino.valor && !destino.valor.startsWith(nossa) && !entrada.substituir_entrega) {
    return fail(
      "state_conflict",
      t("As mensagens deste número já chegam em outro sistema. Se você continuar, elas passam a chegar só aqui."),
      409,
      { requestId, details: { entrega_atual: servidorDe(destino.valor) } },
    );
  }

  const { phoneNumberId, wabaId, token, coexistencia } = credencial.valor;
  let channelSessionId: string | null = null;
  const resposta = await gravarCanalOficial({
    req,
    requestId,
    orgId,
    userId: authz.user.id,
    idioma: authz.user.idioma,
    phoneNumberId,
    wabaId,
    token,
    origem: ORIGEM_DO_SERVICO_DE_CONEXAO,
    // Explícito nos dois casos, como no Embedded Signup: a reconexão não pode herdar a
    // marca de quando o número estava no outro modo.
    metadataExtra: { meta_coexistencia: coexistencia },
    apontarEntrega: (canal) => {
      channelSessionId = canal.channelSessionId;
      return apontarEntregaParaASessao({ ...canal, organizationId: orgId, chave, numeroNoServico: numero, requestId });
    },
  });

  if (resposta.ok) {
    void audit({
      action: "channel.connected",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "channel_session",
      resourceId: channelSessionId,
      requestId,
      metadata: {
        canal: "oficial",
        origem: ORIGEM_DO_SERVICO_DE_CONEXAO,
        phone_number_id: phoneNumberId,
        coexistencia,
        ...(destino.valor ? { entrega_anterior: servidorDe(destino.valor) } : {}),
      },
    });
  }
  return resposta;
}
