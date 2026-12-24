/**
 * O AVISO NA CENTRAL QUANDO UM APLICATIVO CONECTADO SALVA UM RASCUNHO.
 *
 * Um rascunho salvo por um aplicativo conectado (o servidor MCP do CRM ou a API,
 * por token) não vai ao ar: fica esperando alguém publicar pela tela. Só que
 * ninguém era avisado — a edição virava uma linha de auditoria
 * (`ai_agent.version_created` / `ai_agent.version_updated`), e quem administra a
 * empresa não lê auditoria. Este aviso é o leitor humano que essa linha não
 * tinha: nomeia o agente, e o botão leva à tela dele, onde a caixa de publicar
 * mostra o que mudou.
 *
 * `kind = 'other'` + `ref_kind = 'ai_agent'`, como `aviso-de-busca-vazia.ts`: os
 * dois já existem no CHECK de `agent_inbox_items` e nas políticas de destino da
 * Central (`REFERENCIAS_DE_AVISO.ai_agent`, botão "Revisar agente") — sem
 * migration.
 *
 * Quem salva pela TELA não gera aviso: a pessoa está olhando para o rascunho
 * que acabou de gravar. A régua mora AQUI (`userId` nulo = quem gravou foi um
 * token), e não em cada chamador — são três portas de salvar rascunho, e uma
 * régua copiada três vezes diverge na primeira revisão.
 *
 * Sem repetição: um aviso aberto (ou já visto, `ack`) por agente. O aplicativo
 * regrava o mesmo rascunho várias vezes numa conversa, e o TÍTULO é a chave,
 * como nos avisos vizinhos. Resolvido o aviso, o próximo rascunho avisa de novo.
 *
 * NUNCA LANÇA: o rascunho já foi salvo, e o aviso não pode transformar isso em
 * erro para quem salvou. Falha vira `logger.warn`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { AVISO_DE_RASCUNHO_POR_APLICATIVO } from "@/lib/i18n/avisos-da-central";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";

export interface RascunhoSalvo {
  /** De fonte confiável (sessão ou linha do token), nunca do corpo do pedido. */
  organizationId: string;
  agentId: string;
  /** A pessoa que salvou pela tela; `null` quando quem salvou foi um token. */
  userId: string | null;
}

/** Abre o aviso quando o rascunho veio de um aplicativo conectado, e diz se gravou. */
export async function avisaRascunhoPorAplicativo(
  admin: SupabaseClient,
  entrada: RascunhoSalvo,
): Promise<boolean> {
  if (entrada.userId !== null) return false;
  try {
    // Service role bypassa RLS: o filtro de organização é manual. Agente que
    // não é desta empresa não vira aviso — nem com o nome de outra.
    const { data: agente, error: erroDoAgente } = await admin
      .from("ai_agents")
      .select("name")
      .eq("id", entrada.agentId)
      .eq("organization_id", entrada.organizationId)
      .maybeSingle();
    if (erroDoAgente) throw new Error(`leitura do agente: ${erroDoAgente.message}`);
    const nome = (agente as { name?: string | null } | null)?.name;
    if (!nome) return false;

    const idioma = await idiomaDoAviso(admin, entrada.organizationId);
    const titulo = preencher(traduzir(AVISO_DE_RASCUNHO_POR_APLICATIVO.titulo, idioma), { nome });

    // `ack` conta como aberto: alguém já viu e o aviso segue na Central.
    // ponytail: ler e gravar não é atômico — dois salvamentos no mesmo instante
    // podem abrir dois avisos. Se virar ruído, índice único parcial (migration).
    const { data: abertos, error: erroDaBusca } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", entrada.organizationId)
      .eq("kind", "other")
      .eq("ref_kind", "ai_agent")
      .eq("ref_id", entrada.agentId)
      .eq("title", titulo)
      .in("status", ["open", "ack"])
      .limit(1);
    if (erroDaBusca) throw new Error(`busca de aviso existente: ${erroDaBusca.message}`);
    if ((abertos ?? []).length > 0) return false;

    const { error: erroDoInsert } = await admin.from("agent_inbox_items").insert({
      organization_id: entrada.organizationId,
      kind: "other",
      // Nada quebrou: há um rascunho esperando revisão.
      severity: "info",
      title: titulo,
      body: preencher(traduzir(AVISO_DE_RASCUNHO_POR_APLICATIVO.corpo, idioma), { nome }),
      ref_kind: "ai_agent",
      ref_id: entrada.agentId,
    });
    if (erroDoInsert) throw new Error(`aviso não entrou na Central: ${erroDoInsert.message}`);
    return true;
  } catch (err) {
    logger.warn("[rascunho-por-aplicativo] não abri o aviso na Central", {
      organizationId: entrada.organizationId,
      agentId: entrada.agentId,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
    return false;
  }
}
