/**
 * O AVISO NA CENTRAL QUANDO A BUSCA DE FERRAMENTAS VOLTA VAZIA (#484, caminho 3).
 *
 * ─── O que já existia, e o que faltava ──────────────────────────────────────
 *
 * Caminho 1 (PR #1182): o vazio DECLARADO por uma tool parou de ser auditado
 * como sucesso (`success: false`, `desfecho: "sem_resultado"`), e o painel
 * deixou de dizer "0 falhas" enquanto o agente respondia "não temos" a todo
 * cliente. Caminho 2 (PR #2875): o termo buscado subiu para `metadata.termo` e
 * a leitura `fn_agent_tool_usage_por_termo` passou a agrupar por termo.
 *
 * Faltava o laço FECHAR: os dois caminhos gravam em `api_audit_log`, e quem
 * opera o agente não lê audit log. Sem aviso, "procurou e não achou" continua
 * indistinguível de "não houve uso" para quem não abre o painel — e o defeito
 * que a issue mediu (o dono da loja sem saber que falta cadastrar produto)
 * seguia de pé.
 *
 * ─── As escolhas ────────────────────────────────────────────────────────────
 *
 * `kind = 'other'` + `ref_kind = 'ai_agent'`: os dois JÁ existem no CHECK de
 * `agent_inbox_items` e nas políticas de destino da Central
 * (`POLITICAS_DE_AVISO.other`, `REFERENCIAS_DE_AVISO.ai_agent`) — sem migration,
 * sem tabela nova, e o botão do aviso leva à tela do agente, onde mora o painel
 * com os termos e o cadastro que resolve.
 *
 * O TÍTULO carrega o termo e é a CHAVE DA DEDUP: a mesma busca repetida não
 * empilha aviso (o agente busca de novo a cada cliente que pergunta), e termos
 * diferentes são decisões diferentes — cadastrar UM produto, não "revisar a
 * busca".
 *
 * O agente sai do `requestId` do turno: é o MESMO elo que a leitura de uso usa
 * (`api_audit_log.request_id = ai_agent_runs.id`). Quando o ingresso não é de um
 * run (MCP externo, rota HTTP), não há agente — e o aviso vai sem referência,
 * nunca com a de outra empresa.
 *
 * NUNCA LANÇA: o turno do cliente não pode morrer por causa do aviso que pede
 * atenção. A mesma regra de `aviso-de-destino-recusado.ts` e
 * `aviso-de-etapa.handler.ts`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { AVISO_DE_BUSCA_VAZIA, TEXTOS_BUSCA_DE_FERRAMENTAS } from "@/lib/i18n/busca-de-ferramentas";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import type { Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";

export { AVISO_DE_BUSCA_VAZIA, TEXTOS_BUSCA_DE_FERRAMENTAS };

/**
 * O `requestId` só vira consulta quando tem cara de uuid: `ai_agent_runs.id` é
 * uuid, e um id de outra origem estouraria a consulta (22P02) — o aviso se
 * perderia inteiro por causa do botão.
 */
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Teto do termo no título/corpo do aviso — busca colada não vira parágrafo. */
const TETO_DO_TERMO = 120;

export interface BuscaVaziaAVisar {
  termo: string;
}

/**
 * A régua do aviso, separada do I/O: vazio DECLARADO e COM termo.
 *
 * - `motivoDoVazio === null` é vazio que é RESPOSTA (contato sem pedidos, agenda
 *   vazia na janela): não é defeito e não vira aviso.
 * - Sem termo não há o que nomear: "a busca não achou" sem assunto não pede
 *   decisão nenhuma, e o painel já conta a falha por capacidade.
 */
export function buscaVaziaAVisar(entrada: {
  motivoDoVazio: string | null;
  termo: string | null | undefined;
}): BuscaVaziaAVisar | null {
  if (entrada.motivoDoVazio === null) return null;
  const termo = entrada.termo?.trim() ?? "";
  return termo.length > 0 ? { termo } : null;
}

/** Título do aviso — é ele que a dedup compara, já traduzido. */
export function tituloDoAvisoDeBuscaVazia(termo: string, idioma: Idioma): string {
  return preencher(traduzir(AVISO_DE_BUSCA_VAZIA.titulo, idioma), { termo });
}

/** Corpo do aviso: o termo, a capacidade e o que fazer a seguir. */
export function corpoDoAvisoDeBuscaVazia(entrada: {
  termo: string;
  capacidade?: string | null;
  idioma: Idioma;
}): string {
  const capacidade =
    entrada.capacidade?.trim() ||
    traduzir(AVISO_DE_BUSCA_VAZIA.capacidadeDesconhecida, entrada.idioma);
  return preencher(traduzir(AVISO_DE_BUSCA_VAZIA.corpo, entrada.idioma), {
    termo: entrada.termo,
    capacidade,
  });
}

export interface EntradaDoAvisoDeBuscaVazia {
  organizationId: string;
  /** O id do run do turno — o mesmo elo do audit e da leitura de uso. */
  requestId: string;
  toolName: string;
  /** Rótulo humano da capacidade (`catalogEntry(name)?.rotulo`), quando houver. */
  capacidade?: string | null;
  termo: string;
}

/**
 * Abre o aviso (se ainda não houver um aberto para o MESMO termo) e diz se
 * gravou. Falha de banco volta `false` e vira `logger.warn` — nunca exceção.
 */
export async function abreAvisoDeBuscaVazia(
  admin: SupabaseClient,
  entrada: EntradaDoAvisoDeBuscaVazia,
): Promise<boolean> {
  try {
    // O termo é texto do cliente: o título tem teto para não virar um parágrafo
    // colado na busca (e para a dedup comparar sempre a mesma chave). Ele já é
    // gravado por inteiro em `api_audit_log.metadata.termo` (caminho 2).
    const termo = entrada.termo.trim().slice(0, TETO_DO_TERMO);
    if (termo.length === 0) return false;

    const idioma = await idiomaDoAviso(admin, entrada.organizationId);
    const titulo = tituloDoAvisoDeBuscaVazia(termo, idioma);

    const { data: jaAberto, error: erroDaBusca } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", entrada.organizationId)
      .eq("kind", "other")
      .eq("status", "open")
      .eq("title", titulo)
      .limit(1)
      .maybeSingle();
    if (erroDaBusca) throw new Error(`busca de aviso aberto: ${erroDaBusca.message}`);
    if (jaAberto) return false;

    const agenteId = await agenteDoRun(admin, entrada);

    const { error: erroDoInsert } = await admin.from("agent_inbox_items").insert({
      organization_id: entrada.organizationId,
      kind: "other",
      severity: "warn",
      title: titulo,
      body: corpoDoAvisoDeBuscaVazia({
        termo,
        capacidade: entrada.capacidade ?? null,
        idioma,
      }),
      ...(agenteId === null ? {} : { ref_kind: "ai_agent", ref_id: agenteId }),
    });
    if (erroDoInsert) throw new Error(`aviso não entrou na Central: ${erroDoInsert.message}`);
    return true;
  } catch (err) {
    logger.warn("[busca-vazia] não abri o aviso na Central", {
      organizationId: entrada.organizationId,
      toolName: entrada.toolName,
      termo: entrada.termo.slice(0, 120),
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
    return false;
  }
}

/**
 * O agente do run que fez a busca — escopado pela organização do turno.
 *
 * Leitura que falha não derruba o aviso: sem agente ele nasce sem botão, e o
 * corpo continua dizendo o que fazer. O que NÃO se faz é herdar referência de
 * outra empresa por causa de um id repetido entre tenants.
 */
async function agenteDoRun(
  admin: SupabaseClient,
  entrada: EntradaDoAvisoDeBuscaVazia,
): Promise<string | null> {
  if (!UUID_RX.test(entrada.requestId)) return null;
  try {
    const { data } = await admin
      .from("ai_agent_runs")
      .select("agent_id")
      .eq("id", entrada.requestId)
      .eq("organization_id", entrada.organizationId)
      .maybeSingle();
    const agente = (data as { agent_id?: string | null } | null)?.agent_id;
    return typeof agente === "string" && UUID_RX.test(agente) ? agente : null;
  } catch {
    return null;
  }
}
