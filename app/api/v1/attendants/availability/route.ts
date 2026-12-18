/**
 * GET /api/v1/attendants/availability — roster de atendimento da org (org-wide).
 *
 * Visível a agent+ (matriz spec 13 §4 nota 5: a disponibilidade da equipe é
 * insumo operacional do roteamento — quem está online / com folga / com quanta
 * carga). Retorna UMA linha por membro agent+ da org (LEFT JOIN availability),
 * com nome/carga — o painel de gestão (G5-04) consome só este endpoint.
 *
 * LEITOR DECLARADO DA PRESENÇA (issue #996): `present` + `last_heartbeat_at`
 * entram no roster para o painel da Equipe mostrar quem tem a tela aberta agora.
 * É presença DERIVADA (`estaPresente`, prazo em lib/atendimento/presenca.ts) e
 * ela NÃO entra na elegibilidade nem no plantão: `is_available` continua sendo
 * só a decisão, e a jornada continua decidindo o resto (`estaDePlantao`).
 *
 * O SETOR de cada atendente (`sector_id`, migration 0801) vem junto: a tabela
 * da Equipe agrupa e filtra por ele, e uma segunda chamada por linha seria o
 * N+1 que o roster existe para evitar. `null` = sem setor.
 *
 * Por que service role + filtro manual de org (doutrina): a RLS de
 * user_organizations restringe manager a ver só a PRÓPRIA linha (só admin vê o
 * roster inteiro), então listar a equipe pelo client user-scoped devolveria 1
 * linha. O admin client resolve a org de fonte confiável (activeOrg do cookie) e
 * filtra organization_id manualmente. Degrada (availability-only, sem nomes)
 * quando o service role não está configurado (dev), como o /api/v1/team faz.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { ok, fail } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { estaPresente } from "@/lib/atendimento/presenca";
import { isServiceRoleConfigured } from "@/lib/audit";
import { carregarRosterDeAtendimento } from "@/lib/escalacao/atendentes";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const SELECT_COLS =
  "user_id, is_available, capacity, capacity_unlimited, online_any_time, schedule, updated_at, last_heartbeat_at";

interface AvailabilityRow {
  user_id: string;
  is_available: boolean;
  capacity: number;
  capacity_unlimited: boolean;
  online_any_time: boolean;
  schedule: unknown;
  updated_at: string | null;
  last_heartbeat_at: string | null;
}

/**
 * user_id → FILAS da pessoa (migration 9062: N setores por atendente).
 * Org filtrada à mão: o admin client ignora RLS.
 */
async function setoresPorAtendente(
  client: Pick<SupabaseClient, "from">,
  organizationId: string,
): Promise<Map<string, string[]>> {
  const porUsuario = new Map<string, string[]>();
  for (let inicio = 0; ; ) {
    const { data, error } = await client
      .from("attendant_sector_members")
      .select("user_id, sector_id")
      .eq("organization_id", organizationId)
      .order("user_id", { ascending: true })
      .order("sector_id", { ascending: true })
      .range(inicio, inicio + 999);
    if (error) throw new Error(error.message);
    const fatia = (data ?? []) as Array<{ user_id: string; sector_id: string }>;
    for (const m of fatia) {
      const lista = porUsuario.get(m.user_id) ?? [];
      lista.push(m.sector_id);
      porUsuario.set(m.user_id, lista);
    }
    // Para na fatia VAZIA, e avança pelo que veio: com `max_rows` abaixo de mil,
    // uma fatia curta ainda não é o fim da lista.
    if (fatia.length === 0) break;
    inicio += fatia.length;
  }
  return porUsuario;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const agora = new Date();

  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "attendant_availability",
    role: "agent",
    scope: "config:read",
    tokenRole: "admin",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "attendants_availability", requestId);
  if (teto) return teto;
  const orgId = authz.organizationId;

  // Dev sem service role: devolve só as linhas de availability (org-wide via RLS
  // própria da tabela), sem roster completo nem nomes.
  if (!isServiceRoleConfigured()) {
    const supabase = authz.supabase;
    const rows: AvailabilityRow[] = [];
    for (let inicio = 0; ; ) {
      const { data, error } = await supabase
        .from("attendant_availability")
        .select(SELECT_COLS)
        .eq("organization_id", orgId)
        .order("user_id", { ascending: true })
        .range(inicio, inicio + 999);
      if (error) return fail("internal_error", error.message, 500, { requestId });
      const fatia = (data ?? []) as AvailabilityRow[];
      rows.push(...fatia);
      if (fatia.length === 0) break;
      inicio += fatia.length;
    }
    let setores: Map<string, string[]>;
    try {
      setores = await setoresPorAtendente(supabase, orgId);
    } catch (err) {
      return fail("internal_error", err instanceof Error ? err.message : "setores", 500, {
        requestId,
      });
    }
    return ok(
      rows.map((r) => ({
        ...r,
        role: null,
        name: null,
        email: null,
        current_load: 0,
        sector_ids: setores.get(r.user_id) ?? [],
        // Compat (revisão do mantenedor, 31/10): `sector_id` continua saindo
        // com o primeiro setor, para quem já lê este campo não perder dado. Ele
        // só perde a graça quando o N:N acrescenta o segundo — e aí o campo
        // novo (`sector_ids`) é quem manda.
        sector_id: (setores.get(r.user_id) ?? [])[0] ?? null,
        // Presença DERIVADA aqui, e não no cliente: o prazo do sinal mora em
        // `lib/atendimento/presenca.ts`, e uma tela que recalculasse a conta
        // sozinha passaria a discordar do servidor no dia em que o prazo
        // mudasse — a doença que o #720 curou entre a tela e o roteador.
        present: estaPresente(r.last_heartbeat_at, agora),
      })),
      { requestId },
    );
  }

  const admin = createAdminClient();

  // O roster + a carga vivem em lib/escalacao/atendentes.ts porque a capacidade
  // do agente ("quem pode assumir agora?") lê exatamente a mesma coisa. Enquanto
  // a regra morou aqui dentro, o agente escalava para uma fila cega.
  let roster;
  let setores: Map<string, string[]>;
  try {
    [roster, setores] = await Promise.all([
      carregarRosterDeAtendimento(admin, orgId, agora),
      setoresPorAtendente(admin, orgId),
    ]);
  } catch (err) {
    return fail("internal_error", err instanceof Error ? err.message : "roster", 500, {
      requestId,
    });
  }
  if (roster.length === 0) return ok([], { requestId });

  // Nome/email por atendente (mesmo padrão de /api/v1/metrics/attendants). Fica
  // NA ROTA, não na função compartilhada: e-mail é PII e a superfície do agente
  // não recebe e-mail nem telefone de atendente.
  const names = new Map<string, { name: string | null; email: string | null }>();
  await Promise.all(
    roster.map(async ({ userId }) => {
      const { data: userRes } = await admin.auth.admin.getUserById(userId);
      const u = userRes?.user;
      names.set(userId, {
        name: (u?.user_metadata?.full_name as string | undefined) ?? null,
        // E-mail de login só para a sessão: a lista que o token recebe não o leva.
        email: authz.via === "session" ? (u?.email ?? null) : null,
      });
    }),
  );

  const rows = roster.map((m) => ({
    user_id: m.userId,
    role: m.papel,
    name: names.get(m.userId)?.name ?? null,
    email: names.get(m.userId)?.email ?? null,
    is_available: m.disponivel,
    capacity: m.capacidade,
    capacity_unlimited: m.capacidadeSemLimite,
    online_any_time: m.onlineAQualquerHora,
    schedule: m.agenda,
    updated_at: m.atualizadoEm,
    current_load: m.cargaAtual,
    sector_ids: setores.get(m.userId) ?? [],
    sector_id: (setores.get(m.userId) ?? [])[0] ?? null,
    // Presença: "tem sinal recente" — nunca "está de plantão". Os dois campos
    // andam juntos de propósito, para a tela poder dizer as duas coisas sem
    // confundi-las (o selo de Status lê o plantão; a linha de presença lê isto).
    last_heartbeat_at: m.ultimoSinalEm,
    present: m.presente,
  }));

  return ok(rows, { requestId });
}
