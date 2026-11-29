import type { SupabaseClient } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";

import { apenasDeMembrosAtivos } from "@/lib/agenda/google/membros";
import { janelaDaRodada, LOTE_DE_CONEXOES } from "@/lib/agenda/google/rodizio-de-conexoes";
import { configuracaoDaMicrosoft, type AppDaMicrosoft } from "@/lib/agenda/microsoft/config";
import { publicarNoOutlook, type ItemDaFila } from "@/lib/agenda/microsoft/publicacao";
import { COLUNAS_DA_CONEXAO, sincronizarConexao, type ConexaoDaMicrosoft } from "@/lib/agenda/microsoft/sync";
import { PROVEDOR_MICROSOFT } from "@/lib/agenda/tipos";
import { comIdDaRequisicao, fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * O que roda depois do portão do piso ocioso — a saída antecipada é da rota
 * inteira (`tests/unit/cron-passa-pelo-portao.test.ts`).
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "const app",
  "if (!app)",
  "const db",
  "const publicados",
  "const {count}",
  "const elegiveis",
  "const janela",
  "const {data, error}",
  "if (error)",
  "const conexoes",
  "const efeitos",
  "for (conexao of conexoes)",
  "for ([organizationId, efeito] of efeitos)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

/** Teto da rodada: o resto fica para o minuto seguinte, na ordem da fila. */
const LOTE_DA_IDA = 25;

async function publicarPendentes(db: SupabaseClient, app: AppDaMicrosoft): Promise<number> {
  const { data, error } = await db
    .from("calendar_outlook_push_queue")
    .select("organization_id,appointment_id,user_id,connection_id,external_calendar_id")
    .lte("next_attempt_at", new Date().toISOString())
    .order("next_attempt_at")
    .limit(LOTE_DA_IDA);
  // Falha na fila não pode parar a leitura da ocupação.
  if (error) {
    logger.error("[agenda.microsoft.publicacao] fila indisponível", { code: error.code });
    return 0;
  }
  if (!data?.length) return 0;
  // Organização parada não manda convite a ninguém.
  const paradas = new Set(await idsDeOrgsParadas(db));
  const itens = await apenasDeMembrosAtivos(
    db,
    (data as unknown as ItemDaFila[]).filter((i) => !paradas.has(i.organization_id)),
  );
  const efeitos = new Map<string, { processados: number; conflitos: number; falhas: number }>();
  for (const item of itens) {
    const desfecho = await publicarNoOutlook(db, app, item).catch(() => "falha" as const);
    if (desfecho === "inalterado" || desfecho === "ocupado") continue;
    const total = efeitos.get(item.organization_id) ?? { processados: 0, conflitos: 0, falhas: 0 };
    if (desfecho === "processado") total.processados += 1;
    else if (desfecho === "conflito") total.conflitos += 1;
    else total.falhas += 1;
    efeitos.set(item.organization_id, total);
  }
  for (const [organizationId, efeito] of efeitos) {
    if (efeito.processados > 0 || efeito.conflitos > 0 || efeito.falhas > 0)
      await audit({
        action: "agenda.microsoft.sync_executado",
        organizationId,
        metadata: { direcao: "ida", ...efeito },
      });
  }
  return efeitos.size;
}

async function executar(req: NextRequest) {
  if (!autorizaCron(req))
    return comIdDaRequisicao(fail("unauthenticated", "cron secret inválido", 401), req);
  // Instalação sem conta Microsoft conectada não gasta consulta por minuto.
  if (await recursoOcioso("agenda_microsoft")) return ok({ pulado: "recurso_ocioso" });
  const app = await configuracaoDaMicrosoft();
  if (!app) return ok({ pulado: "sem_aplicativo" });

  const db = createAdminClient();
  // A IDA primeiro: o que sair agora já fica fora do espelho lido logo abaixo.
  const publicados = await publicarPendentes(db, app);
  const { count } = await db
    .from("calendar_connections")
    .select("id", { count: "exact", head: true })
    .eq("status", "healthy")
    .eq("provider", PROVEDOR_MICROSOFT);
  const elegiveis = () =>
    db
      .from("calendar_connections")
      .select(COLUNAS_DA_CONEXAO)
      .eq("status", "healthy")
      .eq("provider", PROVEDOR_MICROSOFT)
      .order("id");
  const janela = janelaDaRodada(count, new Date());
  const { data, error } = janela
    ? await elegiveis().range(janela.inicio, janela.fim)
    : await elegiveis().limit(LOTE_DE_CONEXOES);
  if (error)
    return comIdDaRequisicao(fail("internal_error", "Não foi possível ler as conexões do Outlook.", 500), req);

  // Quem saiu da empresa para de ter a agenda lida.
  const conexoes = await apenasDeMembrosAtivos(db, (data ?? []) as unknown as ConexaoDaMicrosoft[]);
  const efeitos = new Map<string, { calendarios: number; falhas: number }>();
  for (const conexao of conexoes) {
    const r = await sincronizarConexao(db, app, conexao);
    if (r.lidas === 0 && r.falhas === 0) continue;
    const total = efeitos.get(conexao.organization_id) ?? { calendarios: 0, falhas: 0 };
    efeitos.set(conexao.organization_id, {
      calendarios: total.calendarios + r.lidas,
      falhas: total.falhas + r.falhas,
    });
  }
  for (const [organizationId, efeito] of efeitos) {
    if (efeito.calendarios > 0 || efeito.falhas > 0)
      await audit({ action: "agenda.microsoft.sync_executado", organizationId, metadata: efeito });
  }
  return ok({ conexoes: conexoes.length, organizacoes: efeitos.size, publicados });
}

export const GET = executar;
export const POST = executar;
