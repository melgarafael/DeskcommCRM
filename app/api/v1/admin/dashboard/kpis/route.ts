import { type NextRequest } from "next/server";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { logger } from "@/lib/logger";
import { normalizarModoDeOrcamento } from "@/lib/agent-engine/edge/llm/orcamento";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";
import { ok } from "@/lib/api/wrappers";
import { corteDaJanela, diasDeAtraso, prazoEmBr } from "@/lib/lgpd/sla";
import { statusEncerradosIn } from "@/lib/lgpd/status-encerrados";

export type AlertSeverity = "critical" | "warning" | "info";
export type AlertKind =
  | "waha_ban"
  | "lgpd_at_risk"
  | "ai_budget"
  | "tenant_pending_overflow";

export interface AlertItem {
  id: string;
  severity: AlertSeverity;
  kind: AlertKind;
  tenant_id: string;
  tenant_name: string;
  message: string;
  link: string;
  created_at: string;
}

export interface DashboardKPIs {
  tenants_active: number;
  conv_pending_10min: number;
  waha_ban_alerts: number;
  lgpd_at_risk: number;
  ai_budget_warnings: number | null;
  alerts: AlertItem[];
}

/**
 * A janela do "LGPD em risco", em dias: o prazo **expira** dentro dela.
 *
 * Uma constante porque as duas leituras desta rota (o KPI e a lista de alertas)
 * têm de usar a MESMA janela — quando eram dois `5 * 24 * 60 * 60 * 1000` escritos
 * em lugares diferentes, nada garantia que continuassem iguais.
 */
const JANELA_DE_RISCO_EM_DIAS = 5;

// GET /api/v1/admin/dashboard/kpis
export async function GET(_req: NextRequest) {
  try {
    await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err);
  }

  const admin = createAdminClient();

  // "LGPD em risco": o KPI e os alertas filtram `due_at` por ESTE corte, e só por ele.
  const corteDeRisco = corteDaJanela(new Date(Date.now()), JANELA_DE_RISCO_EM_DIAS).toISOString();
  // ── KPI counts in parallel ────────────────────────────────────────────────
  const [
    tenantsRes,
    convPendingRes,
    wahaBanRes,
    lgpdRiskRes,
  ] = await Promise.all([
    admin
      .from("organizations")
      .select("*", { count: "exact", head: true })
      .eq("status", "active"),

    admin
      .from("conversations")
      .select("*", { count: "exact", head: true })
      .eq("status", "pending")
      .lt("last_inbound_at", new Date(Date.now() - 10 * 60 * 1000).toISOString()),

    admin
      .from("channel_sessions")
      .select("*", { count: "exact", head: true })
      .or(
        `status.in.(ban_suspected,disconnected_unexpected),and(status.eq.disconnected,updated_at.gt.${new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()})`,
      ),

    admin
      .from("lgpd_requests")
      .select("*", { count: "exact", head: true })
      .not("status", "in", statusEncerradosIn())
      .lte("due_at", corteDeRisco), // expira em até 5 dias: ver `corteDaJanela`
  ]);

  // O KPI de orçamento saiu daqui e passou a ser contado a partir das MESMAS
  // linhas que alimentam os alertas, mais abaixo. O que havia antes: um
  // `admin.rpc("fn_admin_ai_budget_warning_count")` para uma função que NÃO
  // EXISTE (grep global: um hit, a própria chamada). O `error` era descartado,
  // `data` vinha `null`, `typeof null === "object"` caía no fallback — e o
  // fallback era um `count` de `ai_budgets` com `.gte("current_month_consumed_cents", 0)`,
  // filtro sempre verdadeiro porque a coluna é `numeric NOT NULL DEFAULT 0`.
  // O cartão renderizava O TOTAL DE ORGANIZAÇÕES sob o subtítulo "tenants com
  // uso ≥80%", e ninguém tinha como perceber: o número era plausível.

  // ── Alerts: top 20, union from 4 sources ─────────────────────────────────
  const cutoff24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const [
    wahaAlertsRes,
    lgpdAlertsRes,
    monthlyBudgets,
    pendingQueues,
  ] = await Promise.all([
    // WAHA ban alerts with org name
    admin
      .from("channel_sessions")
      .select(`
        id,
        status,
        status_reason,
        organization_id,
        updated_at,
        organizations!inner(display_name)
      `)
      .or(
        `status.in.(ban_suspected,disconnected_unexpected),and(status.eq.disconnected,updated_at.gt.${cutoff24h})`,
      )
      .order("updated_at", { ascending: false })
      .limit(20),

    // LGPD at risk with org name
    admin
      .from("lgpd_requests")
      .select(`
        id,
        status,
        due_at,
        organization_id,
        created_at,
        organizations!inner(display_name)
      `)
      .not("status", "in", statusEncerradosIn())
      .lte("due_at", corteDeRisco) // o MESMO corte e o MESMO operador do KPI
      .order("due_at", { ascending: true })
      .limit(20),

    readMonthlyBudgets(),
    readPendingQueues(),
  ]);

  const alerts: AlertItem[] = [];
  const now = Date.now();

  // WAHA alerts
  for (const row of wahaAlertsRes.data ?? []) {
    const org = (row as { organizations?: { display_name?: string } }).organizations;
    alerts.push({
      id: `waha-${row.id}`,
      severity: row.status === "ban_suspected" ? "critical" : "warning",
      kind: "waha_ban",
      tenant_id: row.organization_id,
      tenant_name: (org as { display_name?: string })?.display_name ?? row.organization_id,
      message:
        row.status === "ban_suspected"
          ? "Sessão WAHA com suspeita de banimento"
          : `Sessão desconectada inesperadamente${row.status_reason ? `: ${row.status_reason}` : ""}`,
      link: `/admin/tenants/${row.organization_id}/health`,
      created_at: row.updated_at,
    });
  }

  // LGPD alerts
  for (const row of lgpdAlertsRes.data ?? []) {
    const org = (row as { organizations?: { display_name?: string } }).organizations;
    // A virada é a MESMA do selo e do balde: `diasDeAtraso > 0`. Comparar
    // `new Date(due_at) < now` marcava "vencida" a partir das 21h da VÉSPERA,
    // porque `due_at` é o início do dia guardado. Medido: 04/10 22:00 em São
    // Paulo com prazo no dia 05/10 já dizia "vencida".
    const isOverdue = diasDeAtraso(row.due_at, new Date(now)) > 0;
    // A data sai do DIA guardado, e não do instante no fuso do PROCESSO: sem
    // `timeZone` explícito, um servidor em UTC e uma máquina de dev em São Paulo
    // imprimiam datas diferentes para o mesmo `due_at` (medido: 05/10 x 04/10).
    const venceEm = prazoEmBr(row.due_at) ?? row.due_at;
    alerts.push({
      id: `lgpd-${row.id}`,
      severity: isOverdue ? "critical" : "warning",
      kind: "lgpd_at_risk",
      tenant_id: row.organization_id,
      tenant_name: (org as { display_name?: string })?.display_name ?? row.organization_id,
      message: isOverdue
        ? `Requisição LGPD vencida em ${venceEm}`
        : `Prazo LGPD expira em ${venceEm}`,
      link: "/admin/lgpd",
      created_at: row.created_at,
    });
  }

  // Count usage even with enforcement off. Only actionable budgets raise alerts.
  const perto = (monthlyBudgets ?? [])
    .map((row) => ({
      organization_id: row.organization_id,
      nome: row.display_name ?? row.organization_id,
      modo: normalizarModoDeOrcamento(row.enforcement_mode),
      pct: Number(row.spent_cents) / row.monthly_limit_cents,
    }))
    .filter((r) => r.pct >= 0.8);

  // One timestamp keeps the percentage ranking stable in the final time sort.
  const budgetReadAt = new Date(now).toISOString();
  for (const row of perto
    .filter((r) => r.modo !== "off")
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 20)) {
    alerts.push({
      id: `budget-${row.organization_id}`,
      severity: "warning",
      kind: "ai_budget",
      tenant_id: row.organization_id,
      tenant_name: row.nome,
      message:
        row.modo === "bloquear"
          ? `Budget IA ${Math.round(row.pct * 100)}% do teto mensal — este tenant escolheu parar a IA no limite`
          : `Budget IA ${Math.round(row.pct * 100)}% do teto mensal`,
      link: `/admin/tenants/${row.organization_id}/health`,
      created_at: budgetReadAt,
    });
  }

  // Use one timestamp so the final sort keeps the busiest queues first.
  const queueReadAt = new Date().toISOString();
  for (const row of pendingQueues) {
    alerts.push({
      id: `overflow-${row.organization_id}`,
      severity: "warning",
      kind: "tenant_pending_overflow",
      tenant_id: row.organization_id,
      tenant_name: row.display_name ?? row.organization_id,
      message: `${row.pending_count} conversas pendentes sem atendimento`,
      link: `/admin/tenants/${row.organization_id}/health`,
      created_at: queueReadAt,
    });
  }

  // Sort: critical first, then by created_at desc
  alerts.sort((a, b) => {
    if (a.severity === b.severity) {
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    }
    return a.severity === "critical" ? -1 : 1;
  });

  const kpis: DashboardKPIs = {
    tenants_active: tenantsRes.count ?? 0,
    conv_pending_10min: convPendingRes.count ?? 0,
    waha_ban_alerts: wahaBanRes.count ?? 0,
    lgpd_at_risk: lgpdRiskRes.count ?? 0,
    ai_budget_warnings: monthlyBudgets === null ? null : perto.length,
    alerts: alerts.slice(0, 20),
  };

  return ok(kpis);
}

// One round trip for all capped tenants. Use the same monthly calculation as
// tenant health and the AI gate, including their definition of the month.
async function readMonthlyBudgets() {
  try {
    const { rows } = await getRequestPool().query<{
      organization_id: string;
      display_name: string;
      enforcement_mode: string | null;
      monthly_limit_cents: number;
      spent_cents: string;
    }>(`
      select b.organization_id, o.display_name, b.enforcement_mode, b.monthly_limit_cents,
             public.fn_gasto_de_ia_do_mes(b.organization_id) as spent_cents
        from public.ai_budgets b
        join public.organizations o on o.id = b.organization_id
       where b.monthly_limit_cents > 0
    `);
    return rows;
  } catch (e) {
    // A failed read cannot establish that all tenants are below the threshold.
    logger.warn("admin-dashboard: monthly AI spending unavailable", { erro: e instanceof Error ? e.message : "desconhecido" });
    return null;
  }
}

// A page of conversations can end halfway through a queue or miss it entirely.
// Only the grouped alerts are bounded by the dashboard's 20-item limit.
async function readPendingQueues() {
  try {
    const { rows } = await getRequestPool().query<{
      organization_id: string;
      display_name: string | null;
      pending_count: string;
    }>(`
      select c.organization_id, o.display_name, count(*) as pending_count
        from public.conversations c
        join public.organizations o on o.id = c.organization_id
       where c.status = 'pending'
       group by c.organization_id, o.display_name
      having count(*) > 50
       order by pending_count desc, c.organization_id
       limit 20
    `);
    return rows;
  } catch (e) {
    logger.warn("admin-dashboard: pending queues unavailable", {
      erro: e instanceof Error ? e.message : "desconhecido",
    });
    return [];
  }
}
