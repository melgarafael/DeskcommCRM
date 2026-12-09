/**
 * Quem pode assumir uma conversa agora — a regra, num lugar só.
 *
 * Ela morava dentro de `app/api/v1/attendants/availability/route.ts` e servia só
 * ao painel de gestão. O agente escalava às cegas: chamava uma pessoa sem saber
 * se havia alguém online, com folga e dentro do horário — e a conversa caía numa
 * fila que ninguém ia puxar. Escalar para o vazio é pior que não escalar, porque
 * o cliente é avisado de que "uma pessoa vai assumir".
 *
 * Extraído (Decisão 4 do briefing IA 360) para que a rota e a capacidade do agente
 * leiam o MESMO roster. A elegibilidade em si continua sendo `isAttendantEligible`
 * (lib/routing/eligibility) — o mesmo predicado do worker de roteamento; aqui só
 * se junta o roster ao cálculo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { estaPresente } from "@/lib/atendimento/presenca";
import { ROLE_RANK, type Role } from "@/lib/auth/types";
import { isAttendantEligible, OPEN_LOAD_STATUSES } from "@/lib/routing/eligibility";
import { availabilityScheduleSchema } from "@/lib/schemas/routing";

const COLUNAS_DISPONIBILIDADE =
  "user_id, is_available, capacity, capacity_unlimited, online_any_time, schedule, updated_at, last_heartbeat_at";

export interface AtendenteDoRoster {
  userId: string;
  papel: Role;
  disponivel: boolean;
  /** null quando a pessoa nunca configurou disponibilidade. */
  capacidade: number | null;
  /** true = sem limite de conversas abertas (A29): `capacidade` não vale para esta pessoa. */
  capacidadeSemLimite: boolean;
  /** true = recebe conversa online a qualquer hora (A29, parte 2): a jornada serve só à Agenda. */
  onlineAQualquerHora: boolean;
  agenda: unknown;
  atualizadoEm: string | null;
  /** Conversas abertas atribuídas — mesma contagem que o worker de roteamento usa. */
  cargaAtual: number;
  /** Carimbo do último sinal de presença; null = nunca abriu com a tela logada. */
  ultimoSinalEm: string | null;
  /**
   * Tem sinal de presença válido agora (prazo em lib/atendimento/presenca.ts).
   *
   * É INFORMAÇÃO, não permissão: `podeAssumirAgora` não a consulta, e nenhum
   * leitor pode usá-la para tirar alguém da fila. Presença que vira gate é a
   * chave de plantão se desligando sozinha outra vez — o defeito do #720.
   */
  presente: boolean;
}

/**
 * O roster de atendimento da organização (agent+), com carga.
 *
 * Service role e filtro `organization_id` explícito por doutrina: a RLS de
 * `user_organizations` deixa manager ver só a própria linha, então listar a
 * equipe pelo client do usuário devolveria uma linha só.
 *
 * `agora` é PARÂMETRO, não `new Date()` escondido: a presença do roster é
 * derivada na leitura, e um relógio implícito aqui faria o mesmo roster dizer
 * coisas diferentes em dois leitores do mesmo instante (o teste é o terceiro).
 */
export async function carregarRosterDeAtendimento(
  admin: SupabaseClient,
  organizationId: string,
  agora: Date,
): Promise<AtendenteDoRoster[]> {
  // O teto do PostgREST também alcança o roster do roteador. Paginar só a tela
  // faria o operador acreditar que a lista é completa enquanto a IA ignora
  // atendentes além de mil ou subconta a carga das conversas abertas.
  const tamanhoDaFatia = 1000;
  async function lerFatias<T>(
    consulta: (
      inicio: number,
      fim: number,
    ) => PromiseLike<{
      data: unknown[] | null;
      error: { message: string } | null;
    }>,
  ): Promise<T[]> {
    const todas: T[] = [];
    for (let inicio = 0; ; inicio += tamanhoDaFatia) {
      const { data, error } = await consulta(inicio, inicio + tamanhoDaFatia - 1);
      if (error) throw new Error(error.message);
      const fatia = (data ?? []) as T[];
      todas.push(...fatia);
      if (fatia.length < tamanhoDaFatia) return todas;
    }
  }
  const members = await lerFatias<{ user_id: string; role: Role }>((inicio, fim) =>
    admin
      .from("user_organizations")
      .select("user_id, role")
      .eq("organization_id", organizationId)
      .is("revoked_at", null)
      .order("user_id", { ascending: true })
      .range(inicio, fim),
  );

  const atendentes = members.filter((m) => ROLE_RANK[m.role] >= ROLE_RANK.agent);
  const userIds = atendentes.map((m) => m.user_id);
  if (userIds.length === 0) return [];

  type LinhaDisponibilidade = {
    user_id: string;
    is_available: boolean;
    capacity: number;
    capacity_unlimited: boolean | null;
    online_any_time: boolean | null;
    schedule: unknown;
    updated_at: string | null;
    last_heartbeat_at: string | null;
  };
  const porUsuario = new Map<string, LinhaDisponibilidade>();
  const cargaPorUsuario = new Map<string, number>();
  // Limita a lista IN para não exceder a URL do PostgREST. Cada conjunto é
  // disjunto e cada fonte percorre todas as suas próprias fatias.
  for (let inicio = 0; inicio < userIds.length; inicio += 100) {
    const ids = userIds.slice(inicio, inicio + 100);
    const [disponibilidades, conversas] = await Promise.all([
      lerFatias<LinhaDisponibilidade>((de, ate) =>
        admin
          .from("attendant_availability")
          .select(COLUNAS_DISPONIBILIDADE)
          .eq("organization_id", organizationId)
          .in("user_id", ids)
          .order("user_id", { ascending: true })
          .range(de, ate),
      ),
      lerFatias<{ assigned_to_user_id: string | null }>((de, ate) =>
        admin
          .from("conversations")
          .select("id, assigned_to_user_id")
          .eq("organization_id", organizationId)
          .in("assigned_to_user_id", ids)
          .in("status", OPEN_LOAD_STATUSES as unknown as string[])
          .order("id", { ascending: true })
          .range(de, ate),
      ),
    ]);
    for (const a of disponibilidades) porUsuario.set(a.user_id, a);
    for (const c of conversas) {
      if (c.assigned_to_user_id)
        cargaPorUsuario.set(
          c.assigned_to_user_id,
          (cargaPorUsuario.get(c.assigned_to_user_id) ?? 0) + 1,
        );
    }
  }

  return atendentes.map((m) => {
    const a = porUsuario.get(m.user_id);
    return {
      userId: m.user_id,
      papel: m.role,
      disponivel: a?.is_available ?? false,
      capacidade: a?.capacity ?? null,
      capacidadeSemLimite: a?.capacity_unlimited === true,
      onlineAQualquerHora: a?.online_any_time === true,
      agenda: a?.schedule ?? { timezone: "America/Sao_Paulo", windows: [] },
      atualizadoEm: a?.updated_at ?? null,
      cargaAtual: cargaPorUsuario.get(m.user_id) ?? 0,
      // Quem nunca emitiu sinal tem `last_heartbeat_at` null, e o roster diz
      // `presente: false` — "não sei quando foi a última vez", que a tela mostra
      // diferente de "o sinal venceu". As duas coisas são ausência de presença.
      ultimoSinalEm: a?.last_heartbeat_at ?? null,
      presente: estaPresente(a?.last_heartbeat_at ?? null, agora),
    };
  });
}

/**
 * Consegue receber uma conversa AGORA? Mesmo predicado do worker de roteamento —
 * disponível ∧ com folga ∧ dentro do horário.
 *
 * Quem nunca configurou disponibilidade tem `capacidade` null: isso é "não
 * configurado", e o worker o trata como fora (só entram linhas de
 * `attendant_availability` com `is_available`). Responder true aqui faria o
 * agente prometer um atendente que o roteamento nunca escolheria.
 */
export function podeAssumirAgora(atendente: AtendenteDoRoster, now: Date): boolean {
  if (atendente.capacidade === null) return false;
  return isAttendantEligible(
    {
      isAvailable: atendente.disponivel,
      capacity: atendente.capacidade,
      capacityUnlimited: atendente.capacidadeSemLimite,
      onlineAnyTime: atendente.onlineAQualquerHora,
      currentLoad: atendente.cargaAtual,
      schedule: availabilityScheduleSchema.parse(atendente.agenda ?? {}),
    },
    now,
  );
}
