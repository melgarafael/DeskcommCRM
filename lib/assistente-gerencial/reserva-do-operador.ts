import "server-only";
import { NextRequest } from "next/server";
import { GET as listarPessoas } from "@/app/api/v1/agenda/pessoas/route";
import { agendaAuthority } from "@/lib/amigo/agenda";
import { chaveDoPasso } from "./assinatura-do-plano";
import { marcarAgendamentoHandler } from "@/app/api/v1/agenda/agendamentos/_handler";
import { ApiError } from "@/lib/api/types";
import { requireSupportWrite } from "@/lib/impersonate/support";

import {
  acesso,
  termo,
  unico,
  semDisparo,
  Impedimento,
  mudou,
  type ContextoPlano,
} from "./preparar-plano";

import { gradeConferida } from "./grade-do-operador";

import { reciboDaOperacao } from "./recibo-do-operador";

import type { Passo } from "./plano";
type PassoReserva = Extract<Passo, { tipo: "reservar" }>;
const indisponivel =
  "O horário não está mais livre. Consulte a agenda do mesmo profissional e escolha outro horário.";
export async function pessoasDaAgenda() {
  const res = await listarPessoas(new NextRequest("http://localhost/api/v1/agenda/pessoas"));
  if (!res.ok) throw new Impedimento("Não foi possível conferir o responsável.");
  const lista: { user_id: string; display_label: string }[] = (await res.json()).data;
  return lista;
}
export async function tipoDaAgenda(c: ContextoPlano, alvo: { id: string } | { nome: string }) {
  await acesso(c, "calendar_event_types");
  let q = c.db
    .from("calendar_event_types")
    .select(
      "id,name,updated_at,default_owner_user_id,service_enabled,external_provider,duration_minutes,requires_confirmation,location_kind,reminder_enabled",
    )
    .eq("organization_id", c.org)
    .eq("is_active", true);
  q = "id" in alvo ? q.eq("id", alvo.id) : q.ilike("name", termo(alvo.nome));
  const { data } = await q.limit(2).throwOnError();
  return unico(data, "Identifique um único tipo de agendamento ativo.");
}
export function escolher(equipe: Awaited<ReturnType<typeof pessoasDaAgenda>>, nome: string) {
  return unico(
    equipe.filter(
      (p) =>
        p.display_label.trim().toLocaleLowerCase("pt-BR") ===
        nome.trim().toLocaleLowerCase("pt-BR"),
    ),
    "Identifique um único responsável ativo pelo nome que aparece na Agenda.",
  );
}
export async function consultarTipo(
  c: ContextoPlano,
  nome: string,
  periodo: { de: string; ate: string } | null,
  profissional?: string,
) {
  await acesso(c, "agenda");
  const x = await tipoDaAgenda(c, { nome });
  const equipe = await pessoasDaAgenda();
  const dono = profissional ? escolher(equipe, profissional).user_id : x.default_owner_user_id;
  const dados = {
    tipo: x.name,
    duracao_minutos: x.duration_minutes,
    responsavel: equipe.find((p) => p.user_id === dono)?.display_label ?? null,
  };
  if (!periodo) return dados;
  if (x.service_enabled || x.external_provider)
    throw new Impedimento("Confira os horários na agenda do serviço ou da integração.");
  if (!dono) throw new Impedimento("Quem deve atender neste horário?");
  const de = new Date(periodo.de),
    ate = new Date(periodo.ate);
  const r = await gradeConferida(c, {
    eventTypeId: x.id,
    ownerUserId: dono,
    de,
    ate,
  });
  return {
    ...dados,
    fuso: r.fusoDaRegra,
    livres: r.slots
      .slice(0, 30)
      .map((s) => ({ inicio: s.inicio.toISOString(), fim: s.fim.toISOString() })),
    parcial: r.slots.length > 30,
  };
}

async function montar(
  c: ContextoPlano,
  q: { agendamento: string; responsavel: string | null; inicio: string },
) {
  const auth = await acesso(c, "agenda");
  if ((await agendaAuthority(c.db, c.org)).provider !== "local")
    throw new Impedimento("Confira este tipo na Agenda do serviço responsável.");
  await semDisparo(c, ["appointment.created", "appointment.confirmed", "appointment.pending"]);
  const evento = await tipoDaAgenda(c, { nome: q.agendamento });
  if (
    evento.service_enabled ||
    evento.external_provider ||
    evento.location_kind === "google_meet" ||
    evento.reminder_enabled
  )
    throw new Impedimento(
      "Confira os lembretes, a integração e o local deste tipo na Agenda antes de reservar.",
    );
  const equipe = await pessoasDaAgenda();
  const profissional = q.responsavel
    ? escolher(equipe, q.responsavel)
    : equipe.find((p) => p.user_id === evento.default_owner_user_id);
  if (!profissional?.display_label) throw new Impedimento("Quem deve atender neste horário?");
  const de = new Date(q.inicio),
    ate = new Date(+de + evento.duration_minutes * 60000);
  if (+de <= Date.now()) throw new Impedimento(indisponivel);
  const grade = await gradeConferida(c, {
    eventTypeId: evento.id,
    ownerUserId: profissional.user_id,
    de,
    ate,
  });
  if (!grade.slots.some((s) => +s.inicio === +de && +s.fim === +ate))
    throw new Impedimento(indisponivel);
  return {
    auth,
    dados: {
      evento: evento.id,
      versaoTipo: evento.updated_at,
      titulo: evento.name,
      dono: profissional.user_id,
      responsavel: profissional.display_label,
      inicio: de.toISOString(),
      fim: ate.toISOString(),
      fuso: grade.fusoDaRegra,
      situacao: evento.requires_confirmation ? ("pending" as const) : ("confirmed" as const),
    },
  };
}

export async function prepararReserva(
  c: ContextoPlano,
  contato: PassoReserva["contato"],
  agendamento: string,
  responsavel: string | null,
  inicio: string,
): Promise<PassoReserva> {
  const { dados } = await montar(c, { agendamento, responsavel, inicio });
  const operacao = chaveDoPasso(c.org, "reservar", [
    c.usuario,
    contato.id,
    dados.evento,
    dados.dono,
    dados.inicio,
  ]);
  return { tipo: "reservar", operacao, contato, ...dados };
}
export async function revisarReserva(c: ContextoPlano, p: PassoReserva) {
  const { dados, auth } = await montar(c, {
    agendamento: p.titulo,
    responsavel: p.responsavel,
    inicio: p.inicio,
  });
  if (Object.entries(dados).some(([k, v]) => p[k as keyof typeof dados] !== v))
    throw new Impedimento(mudou);
  return auth;
}
export async function gravarReserva(c: ContextoPlano, p: PassoReserva, antes: () => Promise<void>) {
  const auth = await revisarReserva(c, p);
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  await antes();
  try {
    const salvo = await marcarAgendamentoHandler(
      c.db,
      {
        organization_id: c.org,
        actor: { type: "user", id: c.usuario, role: auth.org.role },
        requestId: p.operacao,
        idempotencyKey: p.operacao,
        revisaoLocal: true,
      },
      {
        event_type_id: p.evento,
        owner_user_id: p.dono,
        contact_id: p.contato.id,
        starts_at: p.inicio,
        title: p.titulo,
      },
    );
    if (typeof salvo.id !== "string") throw new Impedimento(mudou);
    return salvo.id;
  } catch (e) {
    if (e instanceof ApiError && [403, 404, 409, 422].includes(e.status))
      throw new Impedimento(
        e.code === "agenda_horario_indisponivel" || e.code === "conflict" ? indisponivel : mudou,
      );
    throw e;
  }
}
export async function localizarReserva(c: ContextoPlano, p: PassoReserva) {
  await acesso(c, "agenda");
  await acesso(c, "contacts");
  return reciboDaOperacao(c, p.operacao, "calendar_appointment", "agenda.appointment_created");
}
export async function conferirReserva(c: ContextoPlano, p: PassoReserva, id: string) {
  const recibo = await localizarReserva(c, p);
  if (recibo.id !== id) throw new Impedimento(mudou);
  const { data: x } = await c.db
    .from("calendar_appointments")
    .select(
      "revision,title,status,time_zone,starts_at,ends_at,contato:contacts!contact_id(is_personal,is_anonymized)",
    )
    .eq("organization_id", c.org)
    .eq("id", id)
    .eq("owner_user_id", p.dono)
    .eq("event_type_id", p.evento)
    .eq("contact_id", p.contato.id)
    .eq("authority", "local")
    .maybeSingle()
    .throwOnError();
  if (
    !x?.contato ||
    x.contato.is_personal ||
    x.contato.is_anonymized ||
    x.title !== p.titulo ||
    x.status !== p.situacao ||
    x.time_zone !== p.fuso ||
    Date.parse(x.starts_at) !== Date.parse(p.inicio) ||
    Date.parse(x.ends_at) !== Date.parse(p.fim)
  )
    throw new Impedimento(mudou);
  return { ...recibo, estado: String(x.revision) };
}
