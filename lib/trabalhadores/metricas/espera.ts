import type { SupabaseClient } from "@supabase/supabase-js";

import { instanteDe } from "@/lib/agenda/fuso";
import { diaNoFuso, esperandoDesde, type ConversaParaEspera } from "@/lib/operacao/regras";
import { minutoDoFimDaJanela } from "@/lib/routing/eligibility";
import { availabilityScheduleSchema, type AvailabilitySchedule } from "@/lib/schemas/routing";
import { trabalhadoresDeclarados } from "@/lib/schemas/settings";

import { ler } from "../analise/banco";

const DIA_MS = 86_400_000;
const MINUTO_MS = 60_000;
/** Quem espera há mais que isso já espera demais, por menor que seja o expediente. */
const DIAS_PARA_TRAS = [8, 60] as const;

/**
 * O instante em que alguém teria de ter começado a esperar para completar `minutos` agora. Com jornadas, só anda o
 * tempo em que alguma delas está aberta. Sem nenhuma, vale o relógio inteiro.
 */
export function corteDaEspera(agora: Date, minutos: number, jornadas: readonly AvailabilitySchedule[]): Date {
  const comJanela = [...new Map(jornadas.filter((j) => j.windows.length > 0).map((j) => [JSON.stringify(j), j])).values()];
  if (comJanela.length === 0) return new Date(agora.getTime() - minutos * MINUTO_MS);
  for (const dias of DIAS_PARA_TRAS) {
    let falta = minutos * MINUTO_MS;
    let ate = agora.getTime();
    for (const { inicio, fim } of abertoNosUltimosDias(agora, dias, comJanela)) {
      const ultimo = Math.min(fim, ate);
      if (ultimo <= inicio) continue;
      if (ultimo - inicio >= falta) return new Date(ultimo - falta);
      falta -= ultimo - inicio;
      ate = inicio;
    }
  }
  return new Date(agora.getTime() - DIAS_PARA_TRAS[1] * DIA_MS);
}

/** Do que fecha por último ao que fecha primeiro: quem consome de trás para a frente não conta o mesmo minuto duas vezes. */
function abertoNosUltimosDias(agora: Date, dias: number, jornadas: readonly AvailabilitySchedule[]): { inicio: number; fim: number }[] {
  const abertos: { inicio: number; fim: number }[] = [];
  for (const { timezone, windows } of jornadas) {
    const [ano, mes, dia] = diaNoFuso(agora, timezone).split("-").map(Number) as [number, number, number];
    for (let n = 0; n <= dias; n += 1) {
      const d = new Date(Date.UTC(ano, mes - 1, dia - n));
      const em = (minuto: number) => {
        const c = new Date(d.getTime() + minuto * MINUTO_MS);
        return instanteDe(
          { ano: c.getUTCFullYear(), mes: c.getUTCMonth() + 1, dia: c.getUTCDate(), hora: c.getUTCHours(), minuto: c.getUTCMinutes() }, timezone,
        ).getTime();
      };
      for (const w of windows) {
        if (w.dow !== d.getUTCDay()) continue;
        const [hora, minuto] = w.start.split(":").map(Number) as [number, number];
        abertos.push({ inicio: em(hora * 60 + minuto), fim: em(minutoDoFimDaJanela(w.end)) });
      }
    }
  }
  return abertos.sort((a, b) => b.fim - a.fim);
}

/**
 * Os horários da empresa: os das filas e os de quem atende hoje na equipe (a mesma lista do roteamento, sem quem saiu).
 * O plantão desligado não muda a jornada, e a de quem recebe a qualquer hora vale só para a Agenda.
 */
async function jornadasDaEmpresa(admin: SupabaseClient, orgId: string): Promise<AvailabilitySchedule[]> {
  const [filas, pessoas, membros] = await Promise.all([
    ler<{ schedule: unknown }[]>("horários das filas", admin.from("attendant_sectors").select("schedule").eq("organization_id", orgId)),
    ler<{ user_id: string; schedule: unknown }[]>(
      "horários de quem atende",
      admin.from("attendant_availability").select("user_id, schedule").eq("organization_id", orgId).eq("online_any_time", false),
    ),
    ler<{ user_id: string }[]>(
      "equipe",
      admin
        .from("user_organizations").select("user_id")
        .eq("organization_id", orgId).is("revoked_at", null).in("role", ["agent", "manager", "admin"]),
    ),
  ]);
  const daEquipe = new Set(membros.map((m) => m.user_id));
  return [...filas, ...pessoas.filter((p) => daEquipe.has(p.user_id))].flatMap(({ schedule }) => {
    const lida = availabilityScheduleSchema.safeParse(schedule ?? {});
    return lida.success ? [lida.data] : [];
  });
}

export interface ReguaDaEspera {
  longa: (c: ConversaParaEspera & { channel_session_id: string }) => boolean;
  so_no_horario: boolean;
}

/** A partir de quando a espera é longa: `minutos`, quando a rotina escolheu; senão o do canal; senão o da empresa. */
export async function reguaDaEspera(admin: SupabaseClient, orgId: string, agora: Date, minutos: number | null = null): Promise<ReguaDaEspera> {
  const { settings } = await ler<{ settings: unknown }>("empresa", admin.from("organizations").select("settings").eq("id", orgId).single());
  const { espera_longa_minutos, espera_longa_por_canal, espera_so_no_horario } = trabalhadoresDeclarados(settings);
  const jornadas = espera_so_no_horario ? await jornadasDaEmpresa(admin, orgId) : [];
  const cortes = new Map<number, number>();
  return {
    so_no_horario: jornadas.some((j) => j.windows.length > 0),
    longa: (c) => {
      const limite = minutos ?? espera_longa_por_canal[c.channel_session_id] ?? espera_longa_minutos;
      if (!cortes.has(limite)) cortes.set(limite, corteDaEspera(agora, limite, jornadas).getTime());
      const desde = esperandoDesde(c);
      return desde !== null && Date.parse(desde) <= cortes.get(limite)!;
    },
  };
}
