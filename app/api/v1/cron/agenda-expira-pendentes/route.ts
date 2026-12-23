/**
 * O PEDIDO QUE NINGUÉM DECIDIU LIBERA O HORÁRIO.
 *
 * Um tipo de agendamento com `requires_confirmation` cria o compromisso em
 * `pending`, e `pending` OCUPA o horário — medido: o slot some da lista de
 * livres e uma segunda marcação no mesmo horário é recusada com
 * `agenda_horario_indisponivel`. É a garantia que faz o modo "o cliente pede, uma
 * pessoa confirma" funcionar: entre o pedido e a conferência, ninguém mais leva
 * aquele horário.
 *
 * O que faltava é o outro lado dessa garantia. Sem expiração, **indecisão vira
 * horário travado para sempre**: o pedido que ninguém abriu segura a agenda por
 * semanas, e o efeito é indistinguível de agenda cheia — o próximo cliente ouve
 * "não tenho horário" por causa de um pedido abandonado.
 *
 * ═══ O PRAZO É EM HORAS, E NÃO "A VIRADA DO DIA" ═══
 *
 * A especificação de origem dizia "expira na virada do dia". Não segui, e o
 * motivo é medido: aquela regra vinha de duas migrations que **nunca foram
 * aplicadas** no sistema de origem — ela nunca rodou, então não há comportamento
 * a preservar, só uma escolha a fazer.
 *
 * E ela tem um defeito que só aparece no uso: um pedido feito às 23h expiraria
 * em uma hora, de madrugada, antes de qualquer pessoa acordar para decidir. O
 * prazo em horas trata todo pedido igual, independentemente da hora em que
 * chegou.
 *
 * `pending_expires_after_minutes` é por organização, com default de 24h — quem
 * confere a fila uma vez por dia não perde nada.
 *
 * ═══ O QUE ESTA ROTA NÃO FAZ ═══
 *
 * **Não fala com o cliente.** Expirar é operação interna: a pessoa pediu, não
 * confirmaram, e o horário voltou para a prateleira. Mandar "seu pedido
 * expirou" é uma decisão de produto diferente, e cara — seria a primeira
 * mensagem automática do sistema a dar má notícia.
 *
 * **Não fecha o caso.** O pedido do cliente vive em `agent_cases`, que é outra
 * coisa: quem confere continua vendo que alguém pediu horário, e pode remarcar.
 * O que expira é a RESERVA, não o pedido.
 *
 * **Não toca no que já foi decidido.** Só `pending`. `confirmed`, `cancelled`,
 * `completed` e `no_show` estão fora do filtro — e o `.eq("status","pending")`
 * do UPDATE é a segunda barreira, para o caso de alguém confirmar entre a
 * leitura e a escrita.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { patchDeExpiracao } from "@/lib/agenda/patch-de-expiracao";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { agendaSettingsSchema, MIN_AGENDA_PENDING_EXPIRY_MINUTES } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { buscaEmLotes, IDS_POR_LOTE } from "@/lib/supabase/em-lotes";
import { aposVagaLiberada, varrerOfertasVencidas } from "@/lib/agenda/encaixe-supabase";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { AUTORIDADE_LOCAL } from "@/lib/agenda/autoridade";

export const dynamic = "force-dynamic";

/** Maximum expirations per round; pending requests that are still valid do not consume this budget. */
const LIMITE_DA_VARREDURA = 500;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const agora = new Date();
  const corte = new Date(agora.getTime() - MIN_AGENDA_PENDING_EXPIRY_MINUTES * 60_000).toISOString();

  // A oferta de encaixe tem prazo próprio, mais curto que o do pendente. Com o
  // módulo desligado esta chamada não toca na tabela.
  const encaixes = await varrerOfertasVencidas(admin, { agora });

  const prazoPorOrg = new Map<string, number>();
  const expirados: string[] = [];
  const orgDosExpirados = new Map<string, string>();
  let examinados = 0;
  let mantidos = 0;
  let cursor: { created_at: string; id: string } | null = null;

  // Deadlines differ by organization. A full page of older requests with long
  // deadlines must not hide newer overdue requests. Advance by the last row
  // read using both columns, since several requests may share a timestamp.
  while (expirados.length < LIMITE_DA_VARREDURA) {
    let consulta = admin
      .from("calendar_appointments")
      .select("id, organization_id, created_at, starts_at")
      .eq("status", "pending")
      .eq("authority", AUTORIDADE_LOCAL)
      // No organization can expire a request younger than the schema minimum.
      .lte("created_at", corte);
    if (cursor) {
      consulta = consulta.or(`created_at.gt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.gt.${cursor.id})`);
    }
    const { data, error } = await consulta
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(LIMITE_DA_VARREDURA);

    if (error) {
      logger.error("[agenda-expira-pendentes] consulta falhou", { error: error.message, requestId });
      return fail("internal_error", "Falha ao buscar pendentes.", 500, { requestId });
    }
    const linhas = data ?? [];
    if (linhas.length === 0) break;
    const ultima = linhas[linhas.length - 1]!;
    if (cursor && (ultima.created_at < cursor.created_at ||
      (ultima.created_at === cursor.created_at && ultima.id <= cursor.id))) {
      logger.error("[agenda-expira-pendentes] cursor não avançou", { requestId });
      return fail("internal_error", "Falha ao buscar pendentes.", 500, { requestId });
    }
    cursor = { created_at: ultima.created_at, id: ultima.id };

    const orgs = [...new Set(linhas.map((l) => l.organization_id))].filter((id) => !prazoPorOrg.has(id));
    const { data: configs, error: erroConfigs } = await buscaEmLotes(orgs, (lote) =>
      admin.from("organizations").select("id, settings").in("id", lote),
    );
    if (erroConfigs) {
      logger.error("[agenda-expira-pendentes] configurações não lidas", { error: erroConfigs.message, requestId });
      return fail("internal_error", "Falha ao buscar pendentes.", 500, { requestId });
    }
    for (const o of configs) {
      const s = (o.settings as { agenda?: unknown } | null)?.agenda;
      prazoPorOrg.set(o.id, agendaSettingsSchema.parse(s ?? {}).pending_expires_after_minutes);
    }

    for (const linha of linhas) {
      if (expirados.length === LIMITE_DA_VARREDURA) break;
      examinados += 1;
      const prazo = prazoPorOrg.get(linha.organization_id);
      const nasceu = Date.parse(linha.created_at);
      if (prazo === undefined || Number.isNaN(nasceu) || nasceu + prazo * 60_000 > agora.getTime()) {
        mantidos += 1;
        continue;
      }
      expirados.push(linha.id);
      orgDosExpirados.set(linha.id, linha.organization_id);
    }
  }

  if (expirados.length === 0) {
    return ok(
      { examinados, expirados: 0, mantidos, encaixes: encaixes.vencidas, reoferecidos: encaixes.reoferecidas },
      { requestId },
    );
  }

  // Keep updates within the same URL budget as the batched reads. Preserve
  // the status and authority guards on every batch, including under concurrency.
  let quantos = 0;
  let falhaNaEscrita = false;
  for (let i = 0; i < expirados.length; i += IDS_POR_LOTE) {
    const lote = expirados.slice(i, i + IDS_POR_LOTE);
    const { data: efetivados, error: erroUpdate } = await admin
      .from("calendar_appointments")
      .update(patchDeExpiracao(agora))
      .in("id", lote)
      .eq("status", "pending")
      .eq("authority", AUTORIDADE_LOCAL)
      .select("id");

    if (erroUpdate) {
      logger.error("[agenda-expira-pendentes] update falhou", {
        error: erroUpdate.message,
        tentados: lote.length,
        requestId,
      });
      falhaNaEscrita = true;
      break;
    }
    quantos += efetivados?.length ?? 0;

    // Release the slots for every successful batch even if a later batch fails.
    for (const { id } of efetivados ?? []) {
      const organizationId = orgDosExpirados.get(id);
      if (organizationId) await aposVagaLiberada({ organizationId, appointmentId: id, agora });
    }
  }

  // Rodada que não expirou nada NÃO é mutação e não audita — a lei está no
  // CLAUDE.md §Audit log, e `cron-audita-so-quando-ha-efeito.test.ts` varre o
  // AST desta pasta atrás de `audit` incondicional.
  if (quantos > 0) {
    await audit({
      action: "agenda.pendente_expirado",
      resourceType: "calendar_appointment",
      requestId,
      metadata: { expirados: quantos, examinados },
    });
  }

  if (falhaNaEscrita) {
    return fail("internal_error", "Falha ao expirar pendentes.", 500, { requestId });
  }

  return ok(
    {
      examinados,
      expirados: quantos,
      mantidos,
      encaixes: encaixes.vencidas,
      reoferecidos: encaixes.reoferecidas,
    },
    { requestId },
  );
}

export const GET = handle;
export const POST = handle;
