/**
 * A PROVA CAUSAL do anúncio da Meta, lida de onde ela mora.
 *
 * Gap G10: a atribuição de "este negócio nasceu deste clique do anúncio"
 * (`meta_capi_lead_birth_v1`) vivia SÓ no jsonb `crm_leads.source_metadata` —
 * um dado que se consulta por chave, guardado na forma errada. A migration
 * 9720 criou `meta_ad_attributions` (tabela primeira) e a RPC de nascimento
 * grava as DUAS (compatibilidade); este módulo lê TABELA-PRIMEIRA e só cai no
 * jsonb quando a linha não existe — o lead que nasceu ANTES da 9720, ou a
 * linha que faltou.
 *
 * A prova que sai daqui é SEMPRE completa (clique, mensagem, conversa e
 * instante) porque o despacho que a consome reconfere a âncora da mensagem:
 * uma linha incompleta no banco não inventa dado, cai no jsonb, que a RPC
 * gravou em dupla. É isso que a origem expõe — o despacho sabe se está
 * servido da linha nova ou do legado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { lerProvaMetaLeadSubmitted } from "@/lib/leads/prova-meta-lead-submitted";
import { logger } from "@/lib/logger";

export interface AtribuicaoDaProvaMeta {
  plataforma: "meta_ads";
  source_type: "ad";
  ctwa_clid: string;
  message_id: string;
  conversation_id: string;
  captured_at: string;
  /** De onde a prova foi servida: a linha nova (9720) ou o jsonb legado. */
  origem: "tabela" | "jsonb";
}

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** A linha do banco, como a leitura devolve. Os quatro campos podem faltar. */
interface AtribuicaoCrua {
  ctwa_clid: string | null;
  message_id: string | null;
  conversation_id: string | null;
  captured_at: string | null;
}

/**
 * A linha nova é PROVA quando os quatro campos casam: um clique legível, os
 * dois uuids de âncora e um instante parseável. Faltando qualquer um — linha
 * reconstruída à mão, uuid ilegível, instante ausente — não é prova
 * completa, e quem consome reconfere a âncora: inventar o que faltaria seria
 * fabricar causalidade.
 */
function linhaCompleta(linha: AtribuicaoCrua | null): AtribuicaoCrua | null {
  if (!linha) return null;
  const clid = linha.ctwa_clid?.trim();
  if (!clid || clid.length > 512) return null;
  if (typeof linha.message_id !== "string" || !UUID.test(linha.message_id)) return null;
  if (typeof linha.conversation_id !== "string" || !UUID.test(linha.conversation_id)) return null;
  if (typeof linha.captured_at !== "string" || !Number.isFinite(Date.parse(linha.captured_at)))
    return null;
  return linha;
}

/**
 * TABELA-PRIMEIRA, com fallback no jsonb.
 *
 * Primeiro o `meta_ad_attributions` (a forma nova); sem linha COMPLETA, o
 * jsonb legado. Falha de LEITURA da tabela (instalação ainda anterior à
 * 9720) não é erro: cai no jsonb em vez de derrubar o despacho — o jsonb
 * segue gravado em dupla, então o fallback é sempre possível. A tabela é
 * otimização da leitura, nunca fonte exclusiva.
 */
export async function lerProvaDaAtribuicaoMeta(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
  sourceMetadataJsonb: unknown,
): Promise<AtribuicaoDaProvaMeta | null> {
  const { data, error } = await admin
    .from("meta_ad_attributions")
    .select("ctwa_clid, message_id, conversation_id, captured_at")
    .eq("organization_id", organizationId)
    .eq("lead_id", leadId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!error) {
    const daTabela = linhaCompleta(data as AtribuicaoCrua | null);
    if (daTabela) {
      return {
        plataforma: "meta_ads",
        source_type: "ad",
        ctwa_clid: daTabela.ctwa_clid?.trim() ?? "",
        message_id: daTabela.message_id ?? "",
        conversation_id: daTabela.conversation_id ?? "",
        captured_at: daTabela.captured_at ?? "",
        origem: "tabela",
      };
    }
  } else {
    // A tabela não existe nesta instalação ainda (9720 não aplicada): não é
    // defeito, é a versão anterior. O jsonb cobre.
    logger.warn("[atribuicao-meta] leitura da tabela indisponível — fallback no jsonb", {
      lead_id: leadId,
      detail: error.message.slice(0, 200),
    });
  }

  const doJsonb = lerProvaMetaLeadSubmitted(sourceMetadataJsonb);
  if (!doJsonb) return null;
  return {
    plataforma: "meta_ads",
    source_type: "ad",
    ctwa_clid: doJsonb.ctwa_clid,
    message_id: doJsonb.message_id,
    conversation_id: doJsonb.conversation_id,
    captured_at: doJsonb.captured_at,
    origem: "jsonb",
  };
}
