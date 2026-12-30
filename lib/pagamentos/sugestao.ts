/**
 * A COBRANÇA SUGERIDA pela IA: uma linha com contato, valor e descrição que nunca
 * tocou o gateway. Uma pessoa a revisa no diálogo Cobrar (`criarCobranca` promove
 * a mesma linha) ou a descarta. Sem resposta, vence sozinha.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { MOEDA_PADRAO, formatCents } from "@/lib/money";

import { novoTokenDoAviso } from "./assinatura";
import { avisarSobreCobranca } from "./avisos";
import { cancelarCobranca } from "./cancelar";
import { COLUNAS_DA_COBRANCA, TABELA_DE_COBRANCAS, FalhaDaCobranca, type Cobranca } from "./cobranca";

export const VALIDADE_DA_SUGESTAO_MS = 24 * 3_600_000;

export interface Sugestao {
  organizationId: string;
  conversationId: string;
  contactId: string;
  leadId: string | null;
  propostaId: string | null;
  agentId: string;
  provedor: string;
  valorCents: number;
  descricao: string;
  /** A mensagem do cliente que pediu: a mesma mensagem não abre duas sugestões. */
  chave: string;
}

export async function sugerirCobranca(admin: SupabaseClient, s: Sugestao): Promise<Cobranca> {
  const { data: igual, error: erroDaBusca } = await admin
    .from(TABELA_DE_COBRANCAS)
    .select(COLUNAS_DA_COBRANCA)
    .eq("organization_id", s.organizationId)
    .eq("contact_id", s.contactId)
    .eq("status", "sugerida")
    .eq("valor_cents", s.valorCents)
    .eq("descricao", s.descricao)
    .limit(1)
    .maybeSingle();
  if (erroDaBusca) throw new FalhaDaCobranca("sugestões ilegíveis", erroDaBusca.code);
  if (igual) return igual as unknown as Cobranca;

  const { data, error } = await admin
    .from(TABELA_DE_COBRANCAS)
    .insert({
      organization_id: s.organizationId,
      conversation_id: s.conversationId,
      contact_id: s.contactId,
      lead_id: s.leadId,
      proposta_id: s.propostaId,
      provedor: s.provedor,
      aviso_token_hash: novoTokenDoAviso().hash,
      valor_cents: s.valorCents,
      moeda: MOEDA_PADRAO,
      status: "sugerida",
      descricao: s.descricao,
      origem: "ia",
      criado_por_agente_id: s.agentId,
      chave_de_idempotencia: s.chave,
      ao_pagar: s.propostaId ? "ganhar_negocio" : "so_registrar",
    })
    .select(COLUNAS_DA_COBRANCA)
    .single();
  if (error) {
    if (error.code === "23505") {
      const { data: outra } = await admin.from(TABELA_DE_COBRANCAS).select(COLUNAS_DA_COBRANCA).eq("organization_id", s.organizationId).eq("chave_de_idempotencia", s.chave).maybeSingle();
      if (outra) return outra as unknown as Cobranca;
    }
    throw new FalhaDaCobranca("sugestão não gravada", error.code);
  }
  const nova = data as unknown as Cobranca;
  await avisarSobreCobranca(admin, s.organizationId, nova.id, {
    titulo: "Cobrar {valor}? A IA sugeriu",
    corpo: "O cliente espera a forma de pagar. Revise o valor e a descrição e cobre, ou descarte. Sem resposta, a sugestão some em 24 horas.",
    valores: { valor: formatCents(nova.valor_cents, nova.moeda) },
  });
  return nova;
}

/** Quantas venceram. Uma falha não para as outras. */
export async function vencerSugestoes(admin: SupabaseClient, requestId: string): Promise<number> {
  const { data, error } = await admin
    .from(TABELA_DE_COBRANCAS)
    // Varredura do relógio, por todas as empresas: cada linha é encerrada com a organização DELA.
    .select(COLUNAS_DA_COBRANCA)
    .eq("status", "sugerida")
    .lt("created_at", new Date(Date.now() - VALIDADE_DA_SUGESTAO_MS).toISOString())
    .limit(200);
  if (error) throw new FalhaDaCobranca("sugestões vencidas ilegíveis", error.code);
  let vencidas = 0;
  for (const c of (data ?? []) as unknown as Cobranca[]) {
    try {
      const r = await cancelarCobranca(admin, c, { userId: null, ator: { type: "webhook_source", id: "pagamentos" }, requestId }, "expirada");
      if (r.ok) vencidas++;
    } catch (e) {
      logger.warn("pagamentos.sugestao_nao_venceu", { cobranca_id: c.id, erro: e instanceof Error ? e.message : "desconhecido" });
    }
  }
  return vencidas;
}
