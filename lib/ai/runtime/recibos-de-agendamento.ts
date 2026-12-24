import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { LOCAIS_DE_AGENDAMENTO } from "@/lib/agenda/tipos";
import { rotuloDoLocal } from "@/lib/agenda/locais";
import type { Queryable } from "@/lib/agent-engine/queue/queue";
import { instanteDoBanco } from "@/lib/tempo/agora";
import { fusoValido } from "@/lib/tempo/fusos";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

/** Mutações que tornam qualquer comprovante anterior do turno insuficiente. */
export const ESCRITAS_DE_AGENDAMENTO: ReadonlySet<string> = new Set([
  "crm_amigo_attendance_create",
  "crm_feegow_marcar_consulta",
  "crm_amigo_attendance_reschedule",
  "crm_amigo_attendance_cancel",
  "crm_amigo_attendance_status",
  "crm_book_appointment",
  "crm_find_and_book_appointment",
  "crm_reschedule_appointment",
  "crm_cancel_appointment",
  "crm_confirm_appointment",
  "crm_set_appointment_outcome",
]);

/** Hora ilegível não comprova: `null` nunca coincide nem ordena. */
function mesmoInstante(a: unknown, b: unknown): boolean {
  const instante = instanteDoBanco(a);
  return instante !== null && instante === instanteDoBanco(b);
}

function terminaDepois(inicio: unknown, fim: unknown): boolean {
  const de = instanteDoBanco(inicio);
  const ate = instanteDoBanco(fim);
  return de !== null && ate !== null && ate > de; // ISO em UTC ordena como texto
}

const reciboSchema = z
  .object({
    id: z.uuid(),
    status: z.enum(["confirmed", "cancelled"]),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
    revision: z.number().int().positive(),
  })
  .refine((r) => terminaDepois(r.starts_at, r.ends_at));

type ReciboLocal = z.infer<typeof reciboSchema>;

const comprovanteFeegow = z.object({
  fonte: z.literal("feegow"),
  marcado: z.literal(true),
  recibo_feegow: z.uuid(),
  protocolo_feegow: z.number().int().positive(),
  data: z.iso.date(),
  horario: z.iso.time({ precision: 0 }),
});
type ReciboFeegow = Pick<z.infer<typeof comprovanteFeegow>, "fonte" | "protocolo_feegow" | "data" | "horario"> & {
  id: string;
  status: "confirmed";
  revision: 1;
};
export type ReciboDeAgendamento = ReciboLocal | ReciboFeegow;

function reciboDoFeegow(recibo: ReciboDeAgendamento): recibo is ReciboFeegow {
  return "fonte" in recibo && recibo.fonte === "feegow";
}

/**
 * Só o RESULTADO estruturado de uma mutação bem-sucedida; nunca argumentos ou prosa.
 * `marcado`/`remarcado`/`confirmado` exigem `status="confirmed"`; `cancelado` exige
 * `status="cancelled"`. `cancelado=true` não aplica a checagem de `human_confirmation`
 * (aprovação pendente não impede cancelamento). `error`, `resultado_incerto`,
 * `aguarda_confirmacao` e `agenda_externa_nunca_lida` continuam recusando. Resultado
 * sem datas/revisão (ex. `{ id, status:"cancelled", ja_estava:true }`) não gera recibo.
 */
export function extrairRecibosDeAgendamento(resultado: unknown): ReciboDeAgendamento[] {
  const r = z
    .object({
      marcado: z.boolean().optional(),
      remarcado: z.boolean().optional(),
      confirmado: z.boolean().optional(),
      cancelado: z.boolean().optional(),
      aguarda_confirmacao: z.boolean().optional(),
      agenda_externa_nunca_lida: z.boolean().optional(),
      resultado_incerto: z.boolean().optional(),
      error: z.unknown().optional(),
      compromisso: z.unknown().optional(),
    })
    .safeParse(resultado);
  if (
    !r.success ||
    r.data.error !== undefined ||
    r.data.resultado_incerto ||
    r.data.aguarda_confirmacao ||
    r.data.agenda_externa_nunca_lida
  )
    return [];
  const feegow = comprovanteFeegow.safeParse(resultado);
  if (feegow.success && !r.data.cancelado) {
    const { fonte, recibo_feegow: id, protocolo_feegow, data, horario } = feegow.data;
    return [{ fonte, id, protocolo_feegow, data, horario, status: "confirmed", revision: 1 }];
  }
  const cancelado = r.data.cancelado === true;
  const operacao =
    cancelado || r.data.marcado === true || r.data.remarcado === true || r.data.confirmado === true;
  if (!operacao) return [];
  const compromisso = r.data.compromisso as Record<string, unknown> | null;
  if (!compromisso) return [];
  // `human_confirmation` pendente barra reserva confirmada; cancelamento não.
  if (
    !cancelado &&
    compromisso.human_confirmation !== undefined &&
    !["not_required", "confirmed"].includes(String(compromisso.human_confirmation))
  )
    return [];
  // Reserva de grupo só vale inteira, e o teto coincide com o input da agenda.
  const bruto = Array.isArray(compromisso.appointments) ? compromisso.appointments : [compromisso];
  const recibos = z.array(reciboSchema).min(1).max(20).safeParse(bruto);
  if (!recibos.success) return [];
  const esperado = cancelado ? "cancelled" : "confirmed";
  if (recibos.data.some((rec) => rec.status !== esperado)) return [];
  return recibos.data;
}

const linhaSchema = reciboSchema.and(
  z.object({
    organization_id: z.uuid(),
    contact_id: z.uuid(),
    event_type_id: z.uuid(),
    time_zone: z.string().min(1),
    location_kind: z.enum(LOCAIS_DE_AGENDAMENTO),
    location_details: z.string().nullable(),
    participant_name: z.string().trim().min(1).max(120).nullable(),
    service_requires_confirmation: z.boolean().nullable(),
    service_confirmed_by_user_id: z.uuid().nullable(),
    service_confirmed_at: z.string().nullable(),
    owner_user_id: z.uuid().nullable().optional(),
    calendar_appointment_responsibles: z.array(z.object({ user_id: z.uuid() })).nullable().optional(),
    calendar_event_types: z.object({
      id: z.uuid(),
      organization_id: z.uuid(),
      name: z.string().min(1).max(200),
    }),
  }),
);

type LinhaDeAgendamento = z.infer<typeof linhaSchema>;

interface EvidenciaLocal extends ReciboLocal {
  organization_id: string;
  contact_id: string;
  event_type_id: string;
  tipo: string;
  local: string;
  time_zone: string;
  beneficiario: string | null;
  /** Quem atende ESTA reserva (principal primeiro). Só nomes; vazio não comprova ninguém. */
  profissionais: string[];
}

type EvidenciaFeegow = ReciboFeegow & {
  organization_id: string;
  contact_id: string;
  time_zone: string;
  profissionais?: never;
  beneficiario?: never;
};
export type EvidenciaDeAgendamento = EvidenciaLocal | EvidenciaFeegow;

interface EscopoDoContato {
  organizationId: string;
  contactId: string | null;
}

/**
 * A linha é desta organização e deste contato. Organização, contato e tipo relacionado
 * valem sempre; a exigência de aprovação humana vale só para `status="confirmed"`.
 */
function comprovaReserva(row: LinhaDeAgendamento, escopo: EscopoDoContato): boolean {
  return (
    row.organization_id === escopo.organizationId &&
    row.contact_id === escopo.contactId &&
    row.calendar_event_types.organization_id === escopo.organizationId &&
    row.calendar_event_types.id === row.event_type_id &&
    (row.status !== "confirmed" ||
      !(
        row.service_requires_confirmation === true &&
        (!row.service_confirmed_by_user_id || !row.service_confirmed_at)
      ))
  );
}

type ReservaConferida = {
  evidencia: Omit<EvidenciaLocal, "profissionais">;
  idsDosProfissionais: string[];
};

/** Projeção explícita: não transporta notas, nome do contato responsável, link ou estado Google. */
function projetarEvidencia(row: LinhaDeAgendamento): ReservaConferida {
  // Ids do profissional NÃO entram na evidência: servem só para resolver nomes.
  const idsDosProfissionais = [
    ...new Set(
      [row.owner_user_id ?? null, ...(row.calendar_appointment_responsibles ?? []).map((r) => r.user_id)]
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  return {
    evidencia: {
      id: row.id,
      status: row.status,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      revision: row.revision,
      organization_id: row.organization_id,
      contact_id: row.contact_id,
      event_type_id: row.event_type_id,
      tipo: row.calendar_event_types.name,
      local: rotuloDoLocal(row.location_kind, row.location_details)!,
      time_zone: row.time_zone,
      beneficiario: row.participant_name,
    },
    idsDosProfissionais,
  };
}

/**
 * Único caminho para nome de profissional. UMA leitura para todas as reservas;
 * falha de nome nunca derruba o comprovante. Sem admin → profissionais vazio.
 */
async function comProfissionais(
  admin: SupabaseClient | undefined,
  escopo: EscopoDoContato,
  reservas: ReservaConferida[],
): Promise<EvidenciaLocal[]> {
  const ids = [...new Set(reservas.flatMap((r) => r.idsDosProfissionais))];
  let nomes = new Map<string, string | null>();
  if (admin && ids.length > 0) {
    try {
      nomes = await nomesDosAtendentesCom(admin, escopo.organizationId, ids);
    } catch {
      // falha de nome nunca derruba o comprovante
      nomes = new Map();
    }
  }
  return reservas.map((r) => ({
    ...r.evidencia,
    profissionais: r.idsDosProfissionais
      .map((id) => nomes.get(id) ?? null)
      .map((n) => (typeof n === "string" ? n.trim() : ""))
      .filter((n) => n.length > 0),
  }));
}

/**
 * Confere o recibo atual antes da revisão (inclusive replay de idempotência).
 * A leitura usa service role: filtra organização/contato E o tipo relacionado.
 * Mudança de estado (`row.status === recibo.status` exigido), horário ou revisão
 * descarta; nunca regrava.
 *
 * `confirmed`: tudo-ou-nada ENTRE ELES — se um falha, nenhum confirmado vale.
 * `cancelled`: cada um é conferido sozinho; o que falhar (linha ausente, schema,
 * escopo, status, revisão, horário) sai da lista sem derrubar os demais, e um
 * confirmado que falha não derruba cancelado válido. Erro da consulta lança
 * `booking_evidence_lookup_failed`. Ordem da evidência = ordem dos recibos
 * recebidos. Profissionais são resolvidos uma única vez, no final.
 */
export async function conferirRecibosDeAgendamento(
  db: SupabaseClient,
  escopo: EscopoDoContato,
  recibos: readonly ReciboDeAgendamento[],
): Promise<EvidenciaDeAgendamento[]> {
  if (!escopo.contactId || recibos.length === 0) return [];
  const locais = recibos.filter((r): r is ReciboLocal => !reciboDoFeegow(r));
  const recibosFeegow = recibos.filter(reciboDoFeegow);
  const externos = await conferirRecibosFeegow(db, escopo, recibosFeegow);
  if (!locais.length) return externos;
  const { data, error } = await db
    .from("calendar_appointments")
    .select(
      "id, organization_id, contact_id, event_type_id, status, starts_at, ends_at, revision, time_zone, location_kind, location_details, participant_name, service_requires_confirmation, service_confirmed_by_user_id, service_confirmed_at, owner_user_id, calendar_appointment_responsibles(user_id), calendar_event_types!calendar_appointments_event_type_id_fkey!inner(id, organization_id, name)",
    )
    .eq("organization_id", escopo.organizationId)
    .eq("contact_id", escopo.contactId)
    .eq("calendar_event_types.organization_id", escopo.organizationId)
    .eq("service_block", false)
    .in(
      "id",
      locais.map((r) => r.id),
    );
  if (error) throw new Error("booking_evidence_lookup_failed");
  if (!data) return externos;

  const conferirUm = (recibo: ReciboLocal): ReservaConferida | null => {
    const parsed = linhaSchema.safeParse(data.find((r) => (r as { id?: unknown }).id === recibo.id));
    if (!parsed.success) return null;
    const row = parsed.data;
    if (
      !comprovaReserva(row, escopo) ||
      row.status !== recibo.status ||
      row.revision !== recibo.revision ||
      !mesmoInstante(row.starts_at, recibo.starts_at) ||
      !mesmoInstante(row.ends_at, recibo.ends_at)
    )
      return null;
    return projetarEvidencia(row);
  };

  // confirmed: tudo-ou-nada entre eles.
  const confirmados = new Map<string, ReservaConferida>();
  let confirmadosOk = true;
  for (const recibo of locais) {
    if (recibo.status !== "confirmed") continue;
    const conferida = conferirUm(recibo);
    if (!conferida) {
      confirmadosOk = false;
      continue;
    }
    confirmados.set(recibo.id, conferida);
  }

  // cancelled: cada um sozinho.
  const cancelados = new Map<string, ReservaConferida>();
  for (const recibo of locais) {
    if (recibo.status !== "cancelled") continue;
    const conferida = conferirUm(recibo);
    if (conferida) cancelados.set(recibo.id, conferida);
  }

  // Ordem da evidência = ordem dos recibos recebidos.
  const reservas: ReservaConferida[] = [];
  for (const recibo of locais) {
    const conferida =
      recibo.status === "confirmed"
        ? (confirmadosOk ? confirmados.get(recibo.id) : undefined)
        : cancelados.get(recibo.id);
    if (conferida) reservas.push(conferida);
  }
  // Só no final, depois que as linhas passaram nas conferências.
  return [...await comProfissionais(db, escopo, reservas), ...externos];
}

async function conferirRecibosFeegow(
  admin: SupabaseClient,
  escopo: EscopoDoContato,
  recibos: readonly ReciboFeegow[],
): Promise<EvidenciaFeegow[]> {
  if (!escopo.contactId || recibos.length === 0) return [];
  const { data, error } = await admin.from("feegow_recibos")
    .select("id,organization_id,contact_id,estado,protocolo,dia,horario,fuso")
    .eq("organization_id", escopo.organizationId)
    .eq("contact_id", escopo.contactId)
    .eq("estado", "confirmado")
    .in("id", recibos.map((recibo) => recibo.id));
  if (error) throw new Error("booking_evidence_lookup_failed");
  return recibos.flatMap((recibo) => {
    const linha = data?.find((item) => item.id === recibo.id);
    if (!linha || linha.organization_id !== escopo.organizationId ||
      linha.contact_id !== escopo.contactId || linha.estado !== "confirmado" ||
      linha.protocolo !== recibo.protocolo_feegow || linha.dia !== recibo.data ||
      linha.horario !== recibo.horario || typeof linha.fuso !== "string" || !fusoValido(linha.fuso)
    ) return [];
    return [{
      ...recibo,
      organization_id: linha.organization_id,
      contact_id: linha.contact_id,
      time_zone: linha.fuso,
    }];
  });
}

/** Teto da lista que vai ao revisor. É o mesmo do recibo de grupo. */
export const MAXIMO_DE_RESERVAS_NA_REVISAO = 20;

export interface AgendaDaRevisao<T = EvidenciaDeAgendamento> {
  evidencias: T[];
  /** Há reservas além do teto. Avisa o revisor; não comprova nenhuma delas. */
  parcial: boolean;
}

/**
 * Reserva feita em turno anterior não deixa recibo neste turno. Com evidência
 * comercial na revisão, a confirmação fiel dela era vetada (21 de 24 no #3205).
 *
 * O motor lê pelo `pool`, que ignora RLS: os filtros de organização e contato
 * deste SQL são a guarda, e `comprovaReserva` os confere de novo em cada linha.
 * Revisão e datas saem como JSON: o driver devolveria bigint como texto e
 * timestamptz como Date, e `linhaSchema` descartaria toda linha em silêncio.
 */
export async function lerReservasConfirmadasDoContato(
  db: Queryable,
  escopo: EscopoDoContato,
  agora: Date,
  admin?: SupabaseClient,
): Promise<AgendaDaRevisao<EvidenciaLocal>> {
  if (!escopo.contactId) return { evidencias: [], parcial: false };
  const { rows } = await db.query(
    `select a.id, a.organization_id, a.contact_id, a.event_type_id, a.status,
            a.time_zone, a.location_kind, a.location_details, a.participant_name,
            a.service_requires_confirmation, a.service_confirmed_by_user_id,
            a.owner_user_id,
            to_json(a.revision) as revision,
            to_json(a.service_confirmed_at) as service_confirmed_at,
            to_json(a.starts_at) as starts_at,
            to_json(a.ends_at) as ends_at,
            (select coalesce(json_agg(json_build_object('user_id', r.user_id) order by r.user_id), '[]'::json)
               from calendar_appointment_responsibles r
              where r.organization_id = a.organization_id and r.appointment_id = a.id)
              as calendar_appointment_responsibles,
            json_build_object('id', t.id, 'organization_id', t.organization_id, 'name', t.name)
              as calendar_event_types
       from calendar_appointments a
       join calendar_event_types t
         on t.id = a.event_type_id and t.organization_id = a.organization_id
      where a.organization_id = $1
        and a.contact_id = $2
        and a.service_block = false
        and a.status = 'confirmed'
        and a.ends_at >= $3
      order by a.starts_at
      limit $4`,
    [escopo.organizationId, escopo.contactId, agora.toISOString(), MAXIMO_DE_RESERVAS_NA_REVISAO + 1],
  );
  // Só linhas confirmed (SQL filtra; linha cancelada devolvida por engano não vira evidência),
  // que passaram em comprovaReserva e dentro do teto.
  const reservas = rows.slice(0, MAXIMO_DE_RESERVAS_NA_REVISAO).flatMap((bruta) => {
    const linha = linhaSchema.safeParse(bruta);
    return linha.success && linha.data.status === "confirmed" && comprovaReserva(linha.data, escopo)
      ? [projetarEvidencia(linha.data)]
      : [];
  });
  const evidencias = await comProfissionais(admin, escopo, reservas);
  return { evidencias, parcial: rows.length > MAXIMO_DE_RESERVAS_NA_REVISAO };
}

/**
 * O recibo do turno e, quando ela já é confiável, a agenda gravada.
 *
 * Com escrita em voo, recusada ou incerta, o turno fica só com o recibo: a mutação
 * começa antes de aparecer no banco, e uma leitura em voo comprovaria a reserva que
 * está sendo cancelada. Quando TODAS as escritas do turno já devolveram comprovante
 * (`todaEscritaComprovada`), o banco mostra o resultado delas, e a leitura volta a
 * valer. Sem isso, marcar a consulta nova e cancelar a antiga no mesmo turno apagava
 * o recibo da nova, e o aviso ao cliente era vetado com a consulta já gravada; citar
 * outra consulta dele logo depois de marcar também. Uma escrita que comece DURANTE a
 * leitura muda a geração, e quem chama descarta as evidências.
 *
 * Sem evidência comercial o prompt padrão não veta a confirmação
 * (0 de 6 no #3205), e levar a agenda trocaria o prompt de toda conversa de quem
 * tem reserva.
 */
export async function lerAgendaDaRevisao(
  admin: SupabaseClient,
  db: Queryable,
  escopo: EscopoDoContato,
  turno: {
    recibos: readonly ReciboDeAgendamento[];
    geracaoDaAgenda: number;
    /** `EfeitoDasEscrituras.todaEscritaDaAgendaComprovada()`. */
    todaEscritaComprovada: boolean;
    temEvidenciaComercial: boolean;
    agora: Date;
  },
): Promise<AgendaDaRevisao> {
  if (turno.geracaoDaAgenda === 0 && turno.temEvidenciaComercial) {
    return lerReservasConfirmadasDoContato(db, escopo, turno.agora, admin);
  }
  const lerGravadas = turno.recibos.length > 0 && turno.todaEscritaComprovada;
  const [conferidos, gravadas] = await Promise.all([
    conferirRecibosDeAgendamento(admin, escopo, turno.recibos),
    lerGravadas
      ? // A falha desta leitura não derruba o recibo: a lista segue, avisada como parcial.
        lerReservasConfirmadasDoContato(db, escopo, turno.agora, admin).catch(() => ({
          evidencias: [],
          parcial: true,
        }))
      : { evidencias: [], parcial: false },
  ]);
  const doTurno = new Set(conferidos.map((e) => e.id));
  const todas = [...conferidos, ...gravadas.evidencias.filter((e) => !doTurno.has(e.id))];
  return {
    evidencias: todas.slice(0, MAXIMO_DE_RESERVAS_NA_REVISAO),
    parcial: gravadas.parcial || todas.length > MAXIMO_DE_RESERVAS_NA_REVISAO,
  };
}
