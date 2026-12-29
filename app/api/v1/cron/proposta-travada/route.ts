/**
 * GET/POST /api/v1/cron/proposta-travada — D3.
 *
 * Proposta entra em `enviando` ao ter o número alocado (send/route.ts). Se o
 * processo morrer entre a alocação e a resposta do WhatsApp, a linha fica
 * `enviando` para sempre — o mesmo defeito que `recover-stuck-messages`
 * (issue #129) resolveu para mensagem, aqui para proposta.
 *
 *   - volta `rascunho` toda proposta `enviando` mais velha que 5 min,
 *     RETENDO numero/ano (o número já foi reservado; devolver o abriria
 *     buraco na sequência) e gravando `ultima_falha_envio`;
 *   - abre UM aviso por organização por rodada (`agent_inbox_items`, kind
 *     `proposta_travada`, migration 0401);
 *   - não reenvia nada — mesma doutrina do `recover-stuck-messages`.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { IDS_POR_LOTE } from "@/lib/supabase/em-lotes";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { moduloLigado } from "@/lib/instalacao/modulos";

export const dynamic = "force-dynamic";

export const STUCK_AFTER_MS = 5 * 60 * 1000;
const RECOVERY_LIMIT = 500;

interface PropostaTravada {
  id: string;
  organization_id: string;
  message_id: string | null;
}

export interface RecuperarResult {
  scanned: number;
  revertidas: number;
  organizations: number;
}

export async function recuperarPropostasTravadas(
  admin: ReturnType<typeof createAdminClient>,
  now: Date,
  requestId: string,
  /**
   * O portão POR EMPRESA (#4871), injetado: `handle` passa
   * `(org) => moduloLigado(admin, "propostas", org)`. Obrigatório de propósito —
   * um padrão `async () => true` transformaria "esqueci de passar" em fail-open,
   * que é o defeito que esta fatia conserta.
   */
  permitida: (organizacaoId: string) => Promise<boolean>,
): Promise<RecuperarResult> {
  const cutoff = new Date(now.getTime() - STUCK_AFTER_MS).toISOString();

  const porOrg = new Map<string, PropostaTravada[]>();
  const permissaoPorOrg = new Map<string, boolean>();
  let cursor: string | null = null;
  let scanned = 0;
  let selecionadas = 0;

  // Only eligible proposals consume the recovery budget. A page filled with
  // queued messages or disabled organizations must not hide later rows.
  while (selecionadas < RECOVERY_LIMIT) {
    let consulta = admin
      .from("crm_proposals")
      .select("id, organization_id, message_id")
      .eq("status", "enviando")
      .lt("updated_at", cutoff)
      .order("id", { ascending: true });
    if (cursor !== null) consulta = consulta.gt("id", cursor);
    const { data, error } = await consulta.limit(IDS_POR_LOTE);
    if (error) throw new Error(`query_failed: ${error.message}`);
    const pagina = (data ?? []) as PropostaTravada[];
    if (pagina.length === 0) break;
    const ultimoId = pagina[pagina.length - 1]!.id;
    if (cursor !== null && ultimoId <= cursor) throw new Error("query_failed: proposal cursor did not advance");
    cursor = ultimoId;

    // A queued message is still waiting to send. Returning its proposal to
    // draft would enable a duplicate manual send. A proposal with no message
    // ID is eligible for recovery as before. Each page bounds the IN query.
    const idsDeMensagem = [...new Set(pagina.map((p) => p.message_id).filter((id): id is string => id !== null))];
    const statusPorMensagem = new Map<string, string>();
    if (idsDeMensagem.length > 0) {
      const { data: mensagens, error: msgErr } = await admin.from("messages").select("id, status").in("id", idsDeMensagem);
      if (msgErr) throw new Error(`query_messages_failed: ${msgErr.message}`);
      for (const m of mensagens ?? []) statusPorMensagem.set(m.id, m.status);
    }

    for (const proposta of pagina) {
      scanned += 1;
      if (statusPorMensagem.get(proposta.message_id ?? "") === "queued") continue;
      const orgId = proposta.organization_id;
      if (!permissaoPorOrg.has(orgId)) permissaoPorOrg.set(orgId, await permitida(orgId));
      if (!permissaoPorOrg.get(orgId)) continue;
      const grupo = porOrg.get(orgId) ?? [];
      grupo.push(proposta);
      porOrg.set(orgId, grupo);
      selecionadas += 1;
      if (selecionadas >= RECOVERY_LIMIT) break;
    }
  }

  let revertidas = 0;
  let organizacoesComAviso = 0;

  for (const [orgId, props] of porOrg) {
    // Keep the atomic status guard on every write batch: a concurrent
    // confirmation must never be reverted. Bounded ID lists fit the REST URL.
    const idsAtualizados: string[] = [];
    for (let i = 0; i < props.length; i += IDS_POR_LOTE) {
      const { data: updated, error: updErr } = await admin
        .from("crm_proposals")
        .update({
          status: "rascunho",
          ultima_falha_envio: `Envio não confirmado em ${STUCK_AFTER_MS / 60000} min — devolvida a rascunho por proposta-travada.`,
        })
        .in("id", props.slice(i, i + IDS_POR_LOTE).map((p) => p.id))
        .eq("status", "enviando")
        .select("id");

      if (updErr) {
        logger.error("[proposta-travada] update falhou", { error: updErr.message, organization_id: orgId, requestId });
        continue;
      }
      idsAtualizados.push(...(updated ?? []).map((p) => p.id));
    }
    const n = idsAtualizados.length;
    if (n === 0) continue;
    revertidas += n;
    organizacoesComAviso += 1;

    // A Central mostra o texto como foi gravado: o aviso nasce no idioma da organização.
    const idioma = await idiomaDoAviso(admin, orgId);
    const { error: inboxErr } = await admin.from("agent_inbox_items").insert({
      organization_id: orgId,
      kind: "proposta_travada",
      severity: "critical",
      title:
        n === 1
          ? traduzir("Uma proposta não confirmou o envio", idioma)
          : preencher(traduzir("{n} propostas não confirmaram o envio", idioma), { n }),
      body: preencher(
        traduzir(
          "Ficaram mais de {minutos} minutos em envio e voltaram a rascunho, com o número mantido. Verifique a conexão do WhatsApp e reenvie manualmente — nada foi reenviado sozinho.",
          idioma,
        ),
        { minutos: STUCK_AFTER_MS / 60000 },
      ),
      // "proposal" é a chave de `REFERENCIAS_DE_AVISO` (lib/ai/inbox-destino.ts)
      // — não o nome da tabela. Errar aqui faz o botão "Abrir proposta" nunca
      // aparecer (falha fechada, sem erro visível).
      ref_kind: "proposal",
      ref_id: idsAtualizados[0] ?? null,
    });
    if (inboxErr) {
      logger.error("[proposta-travada] aviso na Central falhou", { error: inboxErr.message, organization_id: orgId, requestId });
    }
  }

  return { scanned, revertidas, organizations: organizacoesComAviso };
}

/**
 * Os passos que rodam DEPOIS do portão do piso ocioso, na ordem do arquivo.
 * `tests/unit/cron-passa-pelo-portao.test.ts` lê o AST e reprova se divergir:
 * passo novo aqui embaixo NÃO roda numa instalação sem proposta em `enviando`.
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "const admin",
  "if (!(await moduloLigado(admin, \"propostas\")))",
  "let result",
  "try",
  "if (result.revertidas > 0)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });

  // #3694 (crédito: @webtecnica): instalação sem NENHUMA proposta em `enviando`
  // saía vazia 117 de 117 vezes. O sinal do piso ocioso é a mesma condição da
  // consulta abaixo (`status = 'enviando'`) — o corte de 5 min continua sendo da
  // rodada real, porque o sinal sem ele é mais largo. Esperar o TTL de 30 s aqui
  // não custa nada: a proposta só é "presa" depois de 5 min.
  if (await recursoOcioso("propostas")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  const admin = createAdminClient();
  // #4871: `propostas` é o módulo dono destas linhas. Instalação desligada não
  // roda — e diz isso na resposta, em vez de um `revertidas: 0` que se confunde
  // com "nada estava preso". Fica DEPOIS do portão do piso ocioso de propósito:
  // instalação ociosa sai antes de pagar a leitura do módulo (é o passo novo
  // declarado em PASSOS_DEPOIS_DO_PORTAO).
  if (!(await moduloLigado(admin, "propostas"))) return ok({ pulado: "modulo_desligado" }, { requestId });

  let result: RecuperarResult;
  try {
    result = await recuperarPropostasTravadas(admin, new Date(), requestId, (orgId) =>
      moduloLigado(admin, "propostas", orgId),
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.error("[proposta-travada] falhou", { error: detail, requestId });
    return fail("internal_error", "Failed to recover stuck proposals.", 500, { requestId });
  }

  if (result.revertidas > 0) {
    void audit({
      action: "proposal.recovered_from_stuck", organizationId: null, bypassedRls: true,
      metadata: result as unknown as Record<string, unknown>, requestId,
    });
  }
  return ok(result, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> { return handle(req); }
export async function POST(req: NextRequest): Promise<Response> { return handle(req); }
