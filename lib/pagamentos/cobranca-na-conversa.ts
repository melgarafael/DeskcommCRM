/**
 * GERAR A COBRANÇA NO GATEWAY DA ORGANIZAÇÃO E ENVIÁ-LA NA CONVERSA (issue #4058,
 * fatia 2).
 *
 * ─── O que esta fatia fecha ──────────────────────────────────────────────────
 *
 * 1. O módulo `link_de_pagamento` é de TABELA (ADR-0002) e a EMPRESA o liga em
 *    `settings.pagamento_na_conversa.ativa`; organização sem o módulo não entra
 *    aqui (nem na rota, que responde 404).
 * 2. A cobrança é emitida ONTEM? Não: é emitida AGORA, no gateway da própria
 *    organização (`gatewayDaOrganizacao`, fatia 1), sem herdar conta da
 *    instalação.
 * 3. O endereço volta para a conversa como mensagem de TEXTO, enviada por uma
 *    PESSOA (o id do usuário da sessão vai como autor), pela mesma porta de
 *    saída do Inbox (`sendMessageHandler`). Nada aqui manda sozinho.
 * 4. A linha da cobrança é UMA: `cobrancas_avulsas` (migration 9345), estendida
 *    com provedor, id no provedor, link e valor pago. O envio fica registrado na
 *    tabela do módulo `pagamento_envios` (criada só na instalação do módulo).
 *
 * A confirmação de pagamento (aviso do provedor → relê no gateway → marca paga →
 * anexa comprovante) mora em `./confirmacao-do-gateway.ts`.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

import {
  criarCobrancaNoGateway,
  type PedidoDeCobrancaNoGateway,
  type ResultadoDaCriacaoNoGateway,
} from "./gateway-do-cliente";
import { gatewayDaOrganizacao, type GatewayEfetivo, type ResultadoDoGateway } from "./gateway-da-organizacao";
import { pagamentoNaConversaLigado } from "./modulo";
import { MOEDA_PADRAO } from "@/lib/money";
import { VALOR_MAXIMO_CENTS } from "./vocabulario";

export const DESCRICAO_MAXIMA = 500;

export interface EntradaDeCobranca {
  organizationId: string;
  conversationId: string;
  userId: string;
  descricao: string;
  valorCents: number;
  /** `AAAA-MM-DD` ou nulo (sem vencimento). */
  vencimento?: string | null;
}

export interface ConversaDaCobranca {
  id: string;
  contact_id: string | null;
  contatoNome: string | null;
  contatoEmail: string | null;
  contatoTelefone: string | null;
}

export interface CobrancaGravada {
  id: string;
  organization_id: string;
  conversation_id: string;
  lead_id: string | null;
  contact_id: string | null;
  descricao: string;
  valor_cents: number;
  moeda: string;
  vencimento: string | null;
  estado: "pendente";
  provedor: string;
  provedor_cobranca_id: string;
  link_url: string;
  created_by_user_id: string;
}

export interface DependenciasDaCobranca {
  moduloLigado: (organizationId: string) => Promise<boolean>;
  lerConversa: (organizationId: string, conversationId: string) => Promise<ConversaDaCobranca | null>;
  lerNegocioAberto: (organizationId: string, contactId: string | null) => Promise<string | null>;
  resolverGateway: (organizationId: string) => Promise<ResultadoDoGateway>;
  criarNoGateway: (
    gateway: GatewayEfetivo,
    pedido: PedidoDeCobrancaNoGateway,
  ) => Promise<ResultadoDaCriacaoNoGateway>;
  gravarCobranca: (cobranca: CobrancaGravada) => Promise<{ ok: boolean }>;
  enviarMensagem: (entrada: {
    organizationId: string;
    conversationId: string;
    userId: string;
    texto: string;
    cobrancaId: string;
  }) => Promise<{ ok: true; mensagemId: string | null } | { ok: false }>;
  gravarEnvio: (entrada: {
    organizationId: string;
    cobrancaId: string;
    conversationId: string;
    mensagemId: string | null;
    userId: string;
  }) => Promise<void>;
  gerarId: () => string;
  agora: () => Date;
  auditar?: (entrada: {
    organizationId: string;
    userId: string;
    cobrancaId: string;
    conversationId: string;
    provedor: string;
    valorCents: number;
  }) => Promise<void>;
}

export type CodigoDaRecusaDaCobranca =
  | "modulo_desligado"
  | "not_found"
  | "validation_failed"
  | "sem_gateway"
  | "gateway_indisponivel"
  | "gateway_recusou"
  | "gateway_fora"
  | "gateway_resposta_invalida"
  | "banco_recusou"
  | "envio_falhou";

export type ResultadoDaCobranca =
  | {
      ok: true;
      cobranca: {
        id: string;
        conversation_id: string;
        descricao: string;
        valor_cents: number;
        moeda: string;
        link_url: string;
        provedor: string;
        provedor_cobranca_id: string;
      };
      mensagemId: string | null;
    }
  | {
      ok: false;
      codigo: CodigoDaRecusaDaCobranca;
      status: 404 | 422 | 500 | 502;
      mensagem: string;
      detalhes?: unknown;
    };

export function formatarReais(cents: number): string {
  const inteiros = Math.floor(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const centavos = String(cents % 100).padStart(2, "0");
  return `R$ ${inteiros},${centavos}`;
}

function dataValida(valor: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  const d = new Date(`${valor}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valor;
}

/** O texto exato que vai para a conversa. Sem CPF, sem dado de pagamento além do link. */
export function montarMensagemDaCobranca(entrada: {
  descricao: string;
  valorCents: number;
  linkUrl: string;
  vencimento: string | null;
}): string {
  const linhas = [`Cobrança: ${entrada.descricao}`, `Valor: ${formatarReais(entrada.valorCents)}`];
  if (entrada.vencimento) {
    const [ano, mes, dia] = entrada.vencimento.split("-");
    linhas.push(`Vencimento: ${dia}/${mes}/${ano}`);
  }
  linhas.push(`Pague por aqui: ${entrada.linkUrl}`);
  return linhas.join("\n");
}

function recusa(
  codigo: CodigoDaRecusaDaCobranca,
  status: 404 | 422 | 500 | 502,
  mensagem: string,
  detalhes?: unknown,
): ResultadoDaCobranca {
  return { ok: false, codigo, status, mensagem, ...(detalhes === undefined ? {} : { detalhes }) };
}

async function enviarMensagemPadrao(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    conversationId: string;
    userId: string;
    texto: string;
    cobrancaId: string;
  },
): Promise<{ ok: true; mensagemId: string | null } | { ok: false }> {
  try {
    const { sendMessageHandler } = await import("@/app/api/v1/messages/_handler");
    const mensagem = await sendMessageHandler(
      admin,
      {
        organization_id: entrada.organizationId,
        actor: { type: "user", id: entrada.userId },
        requestId: randomUUID(),
      },
      {
        conversation_id: entrada.conversationId,
        type: "text",
        body: entrada.texto,
        metadata: {
          pagamento_cobranca_id: entrada.cobrancaId,
          idempotency_key: `pagamento-cobranca:${entrada.cobrancaId}`,
        },
      },
    );
    const linha = mensagem as unknown as { id?: string | null; status?: string | null } | null;
    if (linha?.status === "failed") return { ok: false };
    return { ok: true, mensagemId: linha?.id ?? null };
  } catch (erro) {
    logger.warn("[pagamentos.cobranca] envio da cobrança na conversa falhou", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      cobranca_id: entrada.cobrancaId,
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return { ok: false };
  }
}

export function dependenciasPadrao(admin: SupabaseClient): DependenciasDaCobranca {
  return {
    moduloLigado: (organizationId) => pagamentoNaConversaLigado(admin, organizationId),

    async lerConversa(organizationId, conversationId) {
      const { data, error } = await admin
        .from("conversations")
        .select("id, contact_id")
        .eq("organization_id", organizationId)
        .eq("id", conversationId)
        .maybeSingle();
      if (error) {
        logger.error("[pagamentos.cobranca] conversa ilegível", {
          organization_id: organizationId,
          codigo: error.code ?? null,
        });
        return null;
      }
      const conversa = data as { id: string; contact_id: string | null } | null;
      if (!conversa) return null;

      let contatoNome: string | null = null;
      let contatoEmail: string | null = null;
      let contatoTelefone: string | null = null;
      if (conversa.contact_id) {
        const { data: contatoBruto } = await admin
          .from("contacts")
          .select("name, display_name, email, phone_number")
          .eq("organization_id", organizationId)
          .eq("id", conversa.contact_id)
          .maybeSingle();
        const contato = contatoBruto as {
          name?: string | null;
          display_name?: string | null;
          email?: string | null;
          phone_number?: string | null;
        } | null;
        contatoNome = nomeDoContato(contato);
        contatoEmail = contato?.email ?? null;
        contatoTelefone = contato?.phone_number ?? null;
      }
      return {
        id: conversa.id,
        contact_id: conversa.contact_id,
        contatoNome,
        contatoEmail,
        contatoTelefone,
      };
    },

    async lerNegocioAberto(organizationId, contactId) {
      if (!contactId) return null;
      const { data, error } = await admin
        .from("crm_leads")
        .select("id")
        .eq("organization_id", organizationId)
        .eq("contact_id", contactId)
        .eq("status", "open")
        .limit(2);
      if (error) return null;
      const ids = (data ?? []) as Array<{ id: string }>;
      return ids.length === 1 ? ids[0]!.id : null;
    },

    resolverGateway: (organizationId) => gatewayDaOrganizacao(admin, organizationId),

    criarNoGateway: (gateway, pedido) => criarCobrancaNoGateway(gateway, pedido),

    async gravarCobranca(cobranca) {
      const { error } = await admin.from("cobrancas_avulsas").insert({
        id: cobranca.id,
        organization_id: cobranca.organization_id,
        conversation_id: cobranca.conversation_id,
        lead_id: cobranca.lead_id,
        contact_id: cobranca.contact_id,
        descricao: cobranca.descricao,
        valor_cents: cobranca.valor_cents,
        moeda: cobranca.moeda,
        vencimento: cobranca.vencimento,
        estado: cobranca.estado,
        provedor: cobranca.provedor,
        provedor_cobranca_id: cobranca.provedor_cobranca_id,
        link_url: cobranca.link_url,
        created_by_user_id: cobranca.created_by_user_id,
      });
      if (error) {
        logger.error("[pagamentos.cobranca] cobrança não gravada", {
          organization_id: cobranca.organization_id,
          codigo: error.code ?? null,
        });
        return { ok: false };
      }
      return { ok: true };
    },

    enviarMensagem: (entrada) => enviarMensagemPadrao(admin, entrada),

    async gravarEnvio(entrada) {
      const { error } = await admin.from("pagamento_envios").insert({
        organization_id: entrada.organizationId,
        cobranca_id: entrada.cobrancaId,
        conversation_id: entrada.conversationId,
        mensagem_id: entrada.mensagemId,
        autor_user_id: entrada.userId,
      });
      if (error) {
        // A mensagem já saiu: falhar depois dela esconderia o link de quem enviou.
        logger.warn("[pagamentos.cobranca] envio não registrado no módulo", {
          organization_id: entrada.organizationId,
          cobranca_id: entrada.cobrancaId,
          codigo: error.code ?? null,
        });
      }
    },

    gerarId: () => randomUUID(),
    agora: () => new Date(),

    async auditar(entrada) {
      await audit({
        action: "pagamento.cobranca_enviada",
        actorUserId: entrada.userId,
        organizationId: entrada.organizationId,
        resourceType: "pagamento_cobranca",
        resourceId: entrada.cobrancaId,
        metadata: {
          conversation_id: entrada.conversationId,
          provedor: entrada.provedor,
          valor_cents: entrada.valorCents,
        },
      });
    },
  };
}

export async function criarCobrancaNaConversa(
  admin: SupabaseClient,
  entrada: EntradaDeCobranca,
  parciais: Partial<DependenciasDaCobranca> = {},
): Promise<ResultadoDaCobranca> {
  const deps: DependenciasDaCobranca = { ...dependenciasPadrao(admin), ...parciais };

  // 1. O módulo primeiro: empresa sem o módulo não descobre se a conversa existe.
  if (!(await deps.moduloLigado(entrada.organizationId))) {
    return recusa("modulo_desligado", 404, "Not found");
  }

  // 2. Validação do pedido — valor em centavos, descrição curta, data real.
  const descricao = entrada.descricao.trim();
  if (descricao.length === 0 || descricao.length > DESCRICAO_MAXIMA) {
    return recusa("validation_failed", 422, "Informe uma descrição de até 500 caracteres.", {
      campo: "descricao",
    });
  }
  if (
    !Number.isInteger(entrada.valorCents) ||
    entrada.valorCents <= 0 ||
    entrada.valorCents > VALOR_MAXIMO_CENTS
  ) {
    return recusa("validation_failed", 422, "O valor precisa ser maior que zero e caber no teto.", {
      campo: "valor_cents",
      limite: VALOR_MAXIMO_CENTS,
    });
  }
  const vencimento = entrada.vencimento ?? null;
  if (vencimento !== null && !dataValida(vencimento)) {
    return recusa("validation_failed", 422, "Vencimento inválido.", { campo: "vencimento" });
  }

  // 3. A conversa é DESTA organização (nunca id de outro tenant).
  const conversa = await deps.lerConversa(entrada.organizationId, entrada.conversationId);
  if (!conversa) return recusa("not_found", 404, "Conversa não encontrada.");

  // 4. O gateway é o da PRÓPRIA organização; sem ele não há cobrança.
  const gateway = await deps.resolverGateway(entrada.organizationId);
  if (!gateway.ok) {
    if (gateway.erro === "sem_gateway") {
      return recusa(
        "sem_gateway",
        422,
        "Esta organização ainda não configurou o próprio gateway de pagamento.",
      );
    }
    return recusa("gateway_indisponivel", 500, "Não foi possível ler o gateway da organização.");
  }

  const cobrancaId = deps.gerarId();
  const leadId = await deps.lerNegocioAberto(entrada.organizationId, conversa.contact_id);
  const base = env.NEXT_PUBLIC_APP_URL ?? null;

  // 5. Emite no provedor. Sem link não há mensagem para enviar.
  const criada = await deps.criarNoGateway(gateway.gateway, {
    referencia: cobrancaId,
    descricao,
    valorCents: entrada.valorCents,
    vencimento,
    pagador: {
      nome: conversa.contatoNome,
      email: conversa.contatoEmail,
      telefone: conversa.contatoTelefone,
      contatoId: conversa.contact_id,
    },
    urlDeRetorno: base ? `${base.replace(/\/+$/, "")}/app` : null,
  });
  if (!criada.ok) {
    // O `motivo` do adaptador é wire interno; o código da recusa é o vocabulário
    // da rota (`CodigoDaRecusaDaCobranca`). `resposta_invalida` vira
    // `gateway_resposta_invalida` para não haver dois nomes para o mesmo fato.
    const mapa = {
      gateway_recusou: ["gateway_recusou", "O gateway recusou a emissão da cobrança.", 502],
      gateway_fora: ["gateway_fora", "O gateway não respondeu. Tente de novo em instantes.", 502],
      resposta_invalida: ["gateway_resposta_invalida", "O gateway respondeu sem o link da cobrança.", 502],
    } as const;
    const [codigo, mensagem, status] = mapa[criada.motivo];
    return recusa(codigo, status, mensagem);
  }

  const cobranca: CobrancaGravada = {
    id: cobrancaId,
    organization_id: entrada.organizationId,
    conversation_id: entrada.conversationId,
    lead_id: leadId,
    contact_id: conversa.contact_id,
    descricao,
    valor_cents: entrada.valorCents,
    moeda: MOEDA_PADRAO,
    vencimento,
    estado: "pendente",
    provedor: gateway.gateway.provider,
    provedor_cobranca_id: criada.provedorCobrancaId,
    link_url: criada.linkUrl,
    created_by_user_id: entrada.userId,
  };

  // 6. Grava a cobrança (uma linha só, em `cobrancas_avulsas`).
  const gravou = await deps.gravarCobranca(cobranca);
  if (!gravou.ok) {
    return recusa("banco_recusou", 500, "Não foi possível gravar a cobrança.");
  }

  // 7. Envia o link na conversa, como o usuário da sessão (quem envia é uma pessoa).
  const texto = montarMensagemDaCobranca({
    descricao,
    valorCents: entrada.valorCents,
    linkUrl: criada.linkUrl,
    vencimento,
  });
  const envio = await deps.enviarMensagem({
    organizationId: entrada.organizationId,
    conversationId: entrada.conversationId,
    userId: entrada.userId,
    texto,
    cobrancaId,
  });
  if (!envio.ok) {
    return recusa("envio_falhou", 502, "A cobrança foi emitida, mas a mensagem não saiu.", {
      cobranca_id: cobrancaId,
      link_url: criada.linkUrl,
    });
  }

  await deps.gravarEnvio({
    organizationId: entrada.organizationId,
    cobrancaId,
    conversationId: entrada.conversationId,
    mensagemId: envio.mensagemId,
    userId: entrada.userId,
  });

  await deps.auditar?.({
    organizationId: entrada.organizationId,
    userId: entrada.userId,
    cobrancaId,
    conversationId: entrada.conversationId,
    provedor: gateway.gateway.provider,
    valorCents: entrada.valorCents,
  });

  logger.info("[pagamentos.cobranca] cobrança emitida e enviada na conversa", {
    organization_id: entrada.organizationId,
    conversation_id: entrada.conversationId,
    cobranca_id: cobrancaId,
    provedor: gateway.gateway.provider,
  });

  return {
    ok: true,
    cobranca: {
      id: cobrancaId,
      conversation_id: entrada.conversationId,
      descricao,
      valor_cents: entrada.valorCents,
      moeda: cobranca.moeda,
      link_url: criada.linkUrl,
      provedor: gateway.gateway.provider,
      provedor_cobranca_id: criada.provedorCobrancaId,
    },
    mensagemId: envio.mensagemId,
  };
}
