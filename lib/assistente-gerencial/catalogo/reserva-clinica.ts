import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { executeAmigo } from "@/lib/amigo/service";
import { fichaClinica, pacienteVinculado } from "./paciente-da-clinica";
import { agendarPelaRecepcao } from "@/lib/feegow/agendar";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { chaveDoPasso } from "../assinatura-do-plano";
import { montarRevisao } from "./plano";
import { Impedimento, mudou, parede, unico, type ContextoPlano } from "./preparar-plano";
import {
  abrirAmigo,
  abrirFeegow,
  grade,
  indisponivel,
  permissoes,
  selecaoFeegow,
  type VagasClinicas,
} from "./agenda-clinica";
import type { PassoClinico, pedidoClinico, VagaClinica } from "./clinica-schema";

const conferir = "Não consegui confirmar a reserva. Confira a agenda da clínica antes de repetir.";
const identificar =
  "Confirme o paciente e o contato com a recepção. É necessário um cadastro único já vinculado.";
const normal = (s: string) => s.trim().toLocaleLowerCase("pt-BR");

async function identidade(c: ContextoPlano, v: VagaClinica, responsavel: string, paciente: string) {
  const ficha = await fichaClinica(c, responsavel);
  const contato = ficha.id;
  if (v.selecao.provedor === "amigo") {
    const { contexto, conexao, permite } = await abrirAmigo(c);
    if (
      v.conexao !== conexao ||
      !permite("attendance_create") ||
      !permite("patient_get") ||
      !permite("doctor_dates")
    )
      throw new Impedimento(indisponivel);
    const { id, nome } = await pacienteVinculado(
      c,
      { contexto, conexao, permite, fuso: v.fuso },
      contato,
      paciente,
    );
    return {
      id,
      contato,
      contexto,
      nascimento: null,
      assinatura: chaveDoPasso(c.org, "amigo", [conexao, contato, id, nome]),
    };
  }
  const { agenda, atual, api } = await abrirFeegow(c);
  if (
    !atual.podeAgendar ||
    !agenda.agente_pode_consultar ||
    atual.id !== v.conexao ||
    agenda.unidade_id !== v.unidade ||
    agenda.agente_profissional_id !== v.selecao.profissional ||
    !permissoes.every((p) => agenda.operacoes_catalogo.includes(p)) ||
    !agenda.operacoes_catalogo.includes("buscar_paciente") ||
    v.valor === null
  )
    throw new Impedimento(indisponivel);
  const telefone = ficha.phone_number?.replace(/\D/g, "");
  const nascimento = ficha.birthdate;
  if (
    !telefone ||
    !/^55\d{10,11}$/.test(telefone) ||
    !nascimento ||
    !z.iso.date().safeParse(nascimento).success ||
    normal(paciente) !== normal(ficha.name)
  )
    throw new Impedimento(identificar);
  const id = await (await api()).paciente(telefone.slice(2), nascimento);
  if (!id) throw new Impedimento(identificar);
  return {
    id,
    contato,
    nascimento,
    assinatura: chaveDoPasso(c.org, "feegow", [v.conexao, contato, id, telefone, nascimento]),
  };
}

async function conferirVaga(
  c: ContextoPlano,
  v: VagaClinica,
  pessoa: Awaited<ReturnType<typeof identidade>>,
) {
  const vagas = await grade(c, v.selecao, {
    paciente: pessoa.id,
    contato: pessoa.contato,
    conexao: v.conexao,
  });
  const livre = unico(
    vagas.filter((h) => h.hora === v.hora),
    "Horário indisponível. Consulte a agenda novamente.",
  );
  if (hashDoCorpo(livre) !== hashDoCorpo(v)) throw new Impedimento(mudou);
}
export async function proporConsulta(
  c: ContextoPlano,
  pedido: z.infer<typeof pedidoClinico>,
  fontes: VagasClinicas,
) {
  const vaga = fontes.get(pedido.vaga);
  if (!vaga) throw new Impedimento("Consulte os horários da clínica novamente.");
  const pessoa = await identidade(c, vaga, pedido.contato, pedido.paciente);
  await conferirVaga(c, vaga, pessoa);
  const passo: PassoClinico = {
    tipo: "reserva_clinica",
    operacao: randomUUID(),
    vaga,
    fichaClinica: pessoa.contato,
    responsavel: pedido.contato,
    paciente: pedido.paciente,
    vinculo: pessoa.assinatura,
  };
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    publico: null,
    fuso: vaga.fuso,
    vence: new Date(Date.now() + 5 * 60000).toISOString(),
    passos: [passo],
    conferidos: [],
  });
}
async function reler(c: ContextoPlano, p: PassoClinico) {
  const pessoa = await identidade(c, p.vaga, p.responsavel, p.paciente);
  if (pessoa.contato !== p.fichaClinica || pessoa.assinatura !== p.vinculo)
    throw new Impedimento(mudou);
  return pessoa;
}
export async function revisarConsulta(c: ContextoPlano, p: PassoClinico) {
  const pessoa = await reler(c, p);
  await conferirVaga(c, p.vaga, pessoa);
  return pessoa;
}

export async function gravarConsulta(
  c: ContextoPlano,
  p: PassoClinico,
  antes: () => Promise<void>,
) {
  if (await requireSupportWrite())
    throw new Impedimento("Acompanhamento sem permissão de escrita.");
  const pessoa = await revisarConsulta(c, p);
  const v = p.vaga,
    s = v.selecao;
  await antes();
  if (pessoa.contexto) {
    const r = await executeAmigo(
      { ...pessoa.contexto, contactId: p.fichaClinica, requestId: p.operacao },
      "attendance_create",
      {
        event_id: s.procedimento,
        user_id: s.profissional,
        place_id: s.local,
        start_date: s.data + " " + v.hora,
        patient_id: pessoa.id,
      },
      p.operacao,
    );
    if (r.state !== "confirmed" || r.uncertain || !r.local_appointment_id)
      throw new Impedimento(conferir);
    return;
  }
  if (v.valor === null) throw new Impedimento(mudou);
  const r = await agendarPelaRecepcao(
    {
      contact_id: p.fichaClinica,
      connection_id: v.conexao,
      data: s.data,
      horario: v.hora,
      nascimento: pessoa.nascimento,
      selecao: selecaoFeegow(s),
    },
    {
      organizationId: c.org,
      requestId: p.operacao,
      revisao: {
        usuario: c.usuario,
        contato: p.fichaClinica,
        recibo: p.operacao,
        paciente: pessoa.id,
        valor: v.valor,
        unidade: v.unidade,
        fuso: v.fuso,
        permissoes: [...permissoes, "buscar_paciente"],
      },
    },
  );
  if (!("marcado" in r) || !r.marcado || r.recibo_feegow !== p.operacao || !r.protocolo_feegow)
    throw new Impedimento(conferir);
}

// A recuperação nunca invoca uma escrita nem exige que o horário reservado siga livre.
export async function conferirConsulta(c: ContextoPlano, p: PassoClinico) {
  const pessoa = await reler(c, p);
  const v = p.vaga,
    s = v.selecao;
  const db = createAdminClient();
  if (s.provedor === "feegow") {
    const { data: r } = await db
      .from("feegow_recibos")
      .select("id,selecao,protocolo,criado_em")
      .eq("organization_id", c.org)
      .eq("connection_id", v.conexao)
      .eq("contact_id", p.fichaClinica)
      .eq("id", p.operacao)
      .eq("profissional_id", s.profissional)
      .eq("dia", s.data)
      .eq("horario", v.hora)
      .eq("fuso", v.fuso)
      .eq("estado", "confirmado")
      .maybeSingle()
      .throwOnError();
    if (!r?.protocolo || !r.criado_em || hashDoCorpo(r.selecao) !== hashDoCorpo(selecaoFeegow(s)))
      throw new Impedimento(conferir);
    return { id: p.operacao, versao: r.criado_em as string };
  }
  const { data: op } = await db
    .from("amigo_operations")
    .select("result,updated_at")
    .eq("organization_id", c.org)
    .eq("connection_id", v.conexao)
    .eq("key", p.operacao)
    .eq("operation", "attendance_create")
    .eq("state", "confirmed")
    .maybeSingle()
    .throwOnError();
  const externo = op?.result?.data?.id;
  if (!externo || !op?.updated_at) throw new Impedimento(conferir);
  const { data: link } = await db
    .from("amigo_appointment_links")
    .select("appointment_id,remote_data")
    .eq("organization_id", c.org)
    .eq("connection_id", v.conexao)
    .eq("patient_id", pessoa.id)
    .eq("attendance_id", externo)
    .maybeSingle()
    .throwOnError();
  const a = link?.remote_data;
  const inicio = parede(s.data, v.hora, v.fuso);
  if (
    !link?.appointment_id ||
    a?.patientId !== pessoa.id ||
    a.placeId !== s.local ||
    a.doctorId !== s.profissional ||
    a.eventId !== s.procedimento ||
    a.startsAt !== inicio ||
    !["scheduled", "confirmed"].includes(a.remoteStatus) ||
    a.arrivalOrder
  )
    throw new Impedimento(conferir);
  const { data: marcada } = await c.db
    .from("calendar_appointments")
    .select("id")
    .eq("organization_id", c.org)
    .eq("contact_id", p.fichaClinica)
    .eq("id", link.appointment_id)
    .eq("authority", "amigo")
    .eq("status", "confirmed")
    .eq("starts_at", inicio)
    .maybeSingle()
    .throwOnError();
  if (!marcada) throw new Impedimento(conferir);
  return { id: p.operacao, versao: op.updated_at as string };
}
