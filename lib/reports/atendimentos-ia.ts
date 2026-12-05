import type pg from "pg";

import { sqlContatoInterno } from "@/lib/contacts/tags-internas";
import { fusoValido } from "@/lib/reports/atividades";

const DIA_MS = 86_400_000;
export const MAXIMO_DIAS = 366;

export type CanalDoRelatorio = {
  id: string;
  nome: string;
  arquivado: boolean;
};

export type DiaDeAtendimentos = {
  data: string;
  total: number;
  matricula: number;
  semTema: number;
  experimentais: number;
};

export function periodoDeAtendimentos(
  de: string | string[] | undefined,
  ate: string | string[] | undefined,
  fusoDaEmpresa: string | null | undefined,
) {
  const fuso = fusoDaEmpresa && fusoValido(fusoDaEmpresa) ? fusoDaEmpresa : "America/Sao_Paulo";
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: fuso, year: "numeric", month: "2-digit" })
    .formatToParts(new Date());
  const ano = Number(partes.find((parte) => parte.type === "year")?.value);
  const mes = Number(partes.find((parte) => parte.type === "month")?.value);
  const inicioPadrao = new Date(Date.UTC(ano, mes - 2, 1)).toISOString().slice(0, 10);
  const fimPadrao = new Date(Date.UTC(ano, mes - 1, 0)).toISOString().slice(0, 10);
  const inicio = typeof de === "string" ? de : inicioPadrao;
  const fim = typeof ate === "string" ? ate : fimPadrao;
  const timestamp = (data: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || data.slice(0, 4) === "0000") return Number.NaN;
    const iso = new Date(`${data}T00:00:00.000Z`);
    return Number.isFinite(iso.valueOf()) && iso.toISOString().slice(0, 10) === data
      ? iso.valueOf()
      : Number.NaN;
  };
  const dias = (timestamp(fim) - timestamp(inicio)) / DIA_MS + 1;
  return { inicio, fim, fuso, valido: !Array.isArray(de) && !Array.isArray(ate) && dias >= 1 && dias <= MAXIMO_DIAS };
}

export async function canaisDeAtendimentos(pool: pg.Pool, organizationId: string) {
  const { rows } = await pool.query<CanalDoRelatorio>(
    `select id, coalesce(nullif(trim(display_name), ''), nullif(trim(phone_number), ''), 'WhatsApp') as nome,
                  archived_at is not null as arquivado
             from public.channel_sessions
            where organization_id = $1 and provider in ('waha', 'meta_cloud', 'zernio', 'datafy')
            order by archived_at nulls first, created_at desc`,
    [organizationId],
  );
  return rows;
}

// As intenções do roteador são texto configurável. Os temas genéricos ficam
// de fora para saudações e dúvidas sem evidência comercial não inflarem o total.
const TEMAS_DE_MATRICULA = [
  "quer se matricular", "novas matrículas", "nova matrícula", "matrícula",
  "visita ou aula experimental", "aula experimental", "planos e valores", "preços e planos",
  "modalidades e horários",
];

export async function lerAtendimentos(
  pool: pg.Pool,
  organizationId: string,
  canais: string[],
  periodo: ReturnType<typeof periodoDeAtendimentos>,
): Promise<DiaDeAtendimentos[]> {
  if (!periodo.valido || !canais.length) return [];
  const client = await pool.connect();
  let destruirConexao = false;
  try {
    await client.query("begin read only");
    await client.query("set local statement_timeout = '5s'");
    const { rows } = await client.query<DiaDeAtendimentos>(`
      with limites as (
        select $3::date::timestamp at time zone $5 as inicio,
               ($4::date + 1)::timestamp at time zone $5 as fim
      ), conversas_elegiveis as (
        select v.id
          from public.conversations v
          left join public.contacts c on c.organization_id = v.organization_id and c.id = v.contact_id
         where v.organization_id = $1 and v.channel = 'whatsapp'
           and v.channel_session_id = any($2::uuid[]) and v.is_group is not true
           and (c.id is null or (c.is_personal is not true and not ${sqlContatoInterno("c")}))
      ), respostas as (
        select v.id,
               min(coalesce(m.sent_at, m.created_at)) as primeira,
               max(coalesce(m.sent_at, m.created_at)) as ultima
          from conversas_elegiveis v
          join public.messages m on m.organization_id = $1 and m.conversation_id = v.id
          cross join limites l
         where m.direction = 'outbound' and m.sent_via = 'ai'
           and m.revoked_at is null and m.type not in ('system', 'reaction', 'internal_note')
           and m.metadata->>'historico_importado' is distinct from 'true'
           and m.metadata->>'ai_actor_id' is distinct from 'handoff-orchestrator'
           and (m.status in ('sent', 'delivered', 'read') or m.delivered_at is not null or m.read_at is not null)
           and (m.sent_at >= l.inicio and m.sent_at < l.fim
                or (m.sent_at is null and m.created_at >= l.inicio and m.created_at < l.fim))
         group by v.id
      ), temas as (
        select r.id, bool_or(lower(btrim(d.intent_final)) = any($6::text[])) as matricula
          from public.jev_router_decisions d
          join respostas r on r.id = d.conversation_id
          join public.messages m on m.organization_id = d.organization_id
            and m.id = d.message_id and m.conversation_id = r.id and m.direction = 'inbound'
          cross join limites l
         where d.organization_id = $1 and nullif(btrim(d.intent_final), '') is not null
           and d.created_at >= l.inicio and d.created_at <= r.ultima
           and m.revoked_at is null and m.type not in ('system', 'reaction', 'internal_note')
           and m.metadata->>'historico_importado' is distinct from 'true'
           and coalesce(m.sent_at, m.created_at) >= l.inicio
         group by r.id
      ), por_dia as (
        select (r.primeira at time zone $5)::date as data,
               count(*)::int as total,
               count(*) filter (where t.matricula)::int as matricula,
               count(*) filter (where t.id is null)::int as sem_tema
          from respostas r left join temas t on t.id = r.id
         group by 1
      ), experimentais_por_dia as (
        select (a.created_at at time zone $5)::date as data,
               count(*)::int as experimentais
          from public.calendar_appointments a
          join conversas_elegiveis v on v.id = a.conversation_id
          left join public.calendar_event_types e on e.organization_id = a.organization_id and e.id = a.event_type_id
          cross join limites l
         where a.organization_id = $1 and a.created_at >= l.inicio and a.created_at < l.fim
           and a.created_by_kind = 'ai' and a.status in ('confirmed', 'completed', 'no_show')
           and a.service_block is not true
           and a.title !~* 'reposi'
           and (a.title ~* 'experimental|clase de prueba' or e.name ~* 'experimental|clase de prueba')
         group by 1
      )
      select calendario.data::date::text as data,
             coalesce(p.total, 0) as total,
             coalesce(p.matricula, 0) as matricula,
             coalesce(p.sem_tema, 0) as "semTema",
             coalesce(e.experimentais, 0) as experimentais
        from generate_series($3::date::timestamp, $4::date::timestamp, '1 day') calendario(data)
        left join por_dia p on p.data = calendario.data::date
        left join experimentais_por_dia e on e.data = calendario.data::date
       order by calendario.data`, [organizationId, canais, periodo.inicio, periodo.fim, periodo.fuso, TEMAS_DE_MATRICULA]);
    return rows;
  } finally {
    try {
      await client.query("rollback");
    } catch {
      destruirConexao = true;
    } finally {
      client.release(destruirConexao);
    }
  }
}
