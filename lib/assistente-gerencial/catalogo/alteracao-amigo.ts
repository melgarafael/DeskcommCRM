import "server-only";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { randomUUID } from "node:crypto";
import { diaLocalISO } from "@/lib/agenda/fuso";
import { executeAmigo, linkAmigoPatient } from "@/lib/amigo/service";
import { postgresJournal, privateRequestHash, runDurableOperation } from "@/lib/amigo/operations";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { acesso, Impedimento, mudou, parede, unico, type ContextoPlano } from "./preparar-plano";
import { chaveDoPasso } from "../assinatura-do-plano";
import { montarRevisao } from "./plano";
import { abrirAmigo, grade, type VagasClinicas } from "./agenda-clinica";
import type { PassoAmigo, PedidoAmigo } from "./clinica-schema";
import {
  assinaturaConsulta,
  buscarAmigo,
  fichaClinica,
  historicoAmigo,
  identificar,
  negado,
  pacienteVinculado,
  type Atendimento,
  type ConsultasAmigo,
  type OrigemAmigo,
} from "./paciente-da-clinica";

const operacoes = {
  cadastrar_paciente: "patient_create",
  vincular_paciente: "link_patient",
  alterar_paciente: "patient_update",
  confirmar_consulta: "attendance_status",
  cancelar_consulta: "attendance_cancel",
  remarcar_consulta: "attendance_reschedule",
} as const;
const conferir =
  "Não consegui comprovar o resultado. Confira o vínculo e a agenda no Amigo antes de tentar novamente.";
const exigir = (ok: unknown, motivo = mudou) => {
  if (!ok) throw new Impedimento(motivo);
};
const assinaturaFicha = (c: ContextoPlano, f: Awaited<ReturnType<typeof fichaClinica>>) =>
  chaveDoPasso(c.org, "ficha-amigo", [f.id, f.name, f.phone_number]);
const identidade = (c: ContextoPlano, o: OrigemAmigo, id: number) =>
  chaveDoPasso(c.org, "paciente-amigo", [o.conexao, id]);
const adicionar = (acao: PassoAmigo["acao"]) =>
  acao === "cadastrar_paciente" || acao === "vincular_paciente";

async function origem(c: ContextoPlano, acao: PassoAmigo["acao"]) {
  const o = await abrirAmigo(c);
  exigir(o.permite(operacoes[acao]) && o.permite("patient_get"), negado);
  if (adicionar(acao)) {
    await acesso(c, "amigo_links");
    exigir(
      o.permite("link_patient") && o.permite("patient_search") && o.permite("patient_attendances"),
      negado,
    );
  }
  if (acao.endsWith("_consulta")) {
    await acesso(c, "calendar_appointments");
    exigir(o.permite("patient_attendances"), negado);
  }
  return o;
}

async function espelho(c: ContextoPlano, o: OrigemAmigo, contato: string, a: Atendimento) {
  const { data: link } = await createAdminClient()
    .from("amigo_appointment_links")
    .select("appointment_id,remote_data")
    .eq("organization_id", c.org)
    .eq("connection_id", o.conexao)
    .eq("patient_id", a.patientId)
    .eq("attendance_id", a.remoteId)
    .maybeSingle()
    .throwOnError();
  if (
    !link?.appointment_id ||
    !link.remote_data ||
    assinaturaConsulta(c.org, link.remote_data) !== assinaturaConsulta(c.org, a)
  )
    throw new Impedimento("Atualize a agenda na integração Amigo e consulte novamente.");
  const { data: atual } = await c.db
    .from("calendar_appointments")
    .select("id")
    .eq("organization_id", c.org)
    .eq("authority", "amigo")
    .eq("contact_id", contato)
    .eq("id", link.appointment_id)
    .eq("status", a.localStatus)
    .eq("starts_at", a.startsAt)
    .maybeSingle()
    .throwOnError();
  if (!atual) throw new Impedimento(conferir);
  return atual.id;
}

async function atendimento(
  c: ContextoPlano,
  p: PassoAmigo,
  o: OrigemAmigo,
  id: number,
  depois: boolean,
) {
  const alvo = p.consulta;
  if (!alvo) throw new Impedimento(mudou);
  const inicio = depois && p.vaga ? parede(p.vaga.selecao.data, p.vaga.hora, o.fuso) : alvo.inicio;
  const dia = diaLocalISO(new Date(inicio), o.fuso);
  const { data: link } = await createAdminClient()
    .from("amigo_appointment_links")
    .select("attendance_id")
    .eq("organization_id", c.org)
    .eq("connection_id", o.conexao)
    .eq("patient_id", id)
    .eq("appointment_id", alvo.agenda)
    .maybeSingle()
    .throwOnError();
  if (!link?.attendance_id) throw new Impedimento(conferir);
  const lista = await historicoAmigo(o, p.fichaClinica, id, dia, dia);
  const a = unico(
    lista.filter((x) => x.remoteId === link.attendance_id && x.startsAt === inicio),
    conferir,
  );
  exigir((await espelho(c, o, p.fichaClinica, a)) === alvo.agenda, conferir);
  if (depois) {
    if (p.acao === "cancelar_consulta") exigir(a.remoteStatus === "canceled", conferir);
    if (p.acao === "confirmar_consulta") exigir(a.remoteStatus === "confirmed", conferir);
    if (p.vaga) {
      const s = p.vaga.selecao;
      exigir(
        ["scheduled", "confirmed"].includes(a.remoteStatus) &&
          a.doctorId === s.profissional &&
          a.eventId === s.procedimento &&
          a.placeId === s.local &&
          !a.arrivalOrder,
        conferir,
      );
    }
    return a;
  }
  exigir(
    assinaturaConsulta(c.org, a) === alvo.versao &&
      Date.parse(inicio) > Date.now() &&
      ["scheduled", "confirmed"].includes(a.remoteStatus),
  );
  if (p.acao === "confirmar_consulta")
    exigir(a.remoteStatus === "scheduled", "A consulta já está confirmada.");
  if (p.vaga) {
    const v = p.vaga,
      s = v.selecao;
    exigir(
      !a.arrivalOrder &&
        s.provedor === "amigo" &&
        v.conexao === o.conexao &&
        s.profissional === a.doctorId &&
        s.procedimento === a.eventId &&
        s.local === a.placeId &&
        parede(s.data, v.hora, o.fuso) !== a.startsAt,
      "Para remarcar, escolha outra vaga com o mesmo profissional, local e procedimento.",
    );
    const vagas = await grade(c, s, { paciente: id, contato: p.fichaClinica, conexao: o.conexao });
    const atual = unico(
      vagas.filter((x) => x.hora === v.hora),
      "A vaga mudou. Consulte os horários de novo.",
    );
    exigir(hashDoCorpo(atual) === hashDoCorpo(v));
  }
  return a;
}

export async function revisarAmigo(c: ContextoPlano, p: PassoAmigo) {
  const o = await origem(c, p.acao);
  const f = await fichaClinica(c, p.responsavel);
  exigir(
    o.conexao === p.conexao &&
      o.fuso === p.fuso &&
      f.id === p.fichaClinica &&
      assinaturaFicha(c, f) === p.assinaturaFicha,
  );
  if (adicionar(p.acao)) {
    const id = await buscarAmigo(o, f, p.paciente);
    exigir((id === null ? null : identidade(c, o, id)) === p.identidade);
    const db = createAdminClient();
    const { data } = await db
      .from("amigo_patient_links")
      .select("patient_id")
      .eq("organization_id", c.org)
      .eq("connection_id", o.conexao)
      .eq("contact_id", f.id)
      .limit(1)
      .throwOnError();
    exigir(!data.length, "O contato já tem vínculo. Confira a ficha na recepção.");
    if (id !== null) {
      const { data: existente } = await db
        .from("amigo_patient_links")
        .select("patient_id")
        .eq("organization_id", c.org)
        .eq("connection_id", o.conexao)
        .eq("patient_id", id)
        .maybeSingle()
        .throwOnError();
      exigir(!existente, identificar);
    }
    return { o, id, consulta: null };
  }
  const { id } = await pacienteVinculado(c, o, f.id, p.paciente);
  exigir(identidade(c, o, id) === p.identidade);
  const consulta = p.consulta ? await atendimento(c, p, o, id, false) : null;
  return { o, id, consulta };
}

export async function proporAmigo(
  c: ContextoPlano,
  pedido: PedidoAmigo,
  refs: ConsultasAmigo,
  vagas: VagasClinicas,
) {
  const o = await origem(c, pedido.acao);
  const ref = "consulta" in pedido ? refs.get(pedido.consulta) : undefined;
  if (
    "consulta" in pedido &&
    (!ref || ref.org !== c.org || ref.usuario !== c.usuario || ref.conexao !== o.conexao)
  )
    throw new Impedimento("Consulte as marcações do paciente nesta conversa antes de alterar.");
  const nomes = "contato" in pedido ? pedido : ref!;
  const f = await fichaClinica(c, nomes.contato);
  const id = adicionar(pedido.acao)
    ? await buscarAmigo(o, f, nomes.paciente)
    : (await pacienteVinculado(c, o, f.id, nomes.paciente)).id;
  if (pedido.acao === "cadastrar_paciente" && id !== null)
    throw new Impedimento("Já há um cadastro com esse nome. Confira o vínculo.");
  if (pedido.acao === "vincular_paciente" && !id) throw new Impedimento(identificar);
  if ("novo_nome" in pedido) exigir(pedido.novo_nome !== nomes.paciente, "O nome já é esse.");
  const vaga = "vaga" in pedido ? vagas.get(pedido.vaga) : null;
  if (vaga === undefined) throw new Impedimento("Consulte novamente a vaga no Amigo.");
  if (ref) exigir(ref.ficha === f.id && ref.atendimento.patientId === id);
  const a = ref?.atendimento;
  const passo: PassoAmigo = {
    tipo: "alteracao_amigo",
    acao: pedido.acao,
    operacao: randomUUID(),
    conexao: o.conexao,
    fuso: o.fuso,
    responsavel: f.name,
    paciente: nomes.paciente,
    fichaClinica: f.id,
    assinaturaFicha: assinaturaFicha(c, f),
    identidade: id === null ? null : identidade(c, o, id),
    novoNome: "novo_nome" in pedido ? pedido.novo_nome : null,
    vaga,
    consulta: a
      ? {
          agenda: await espelho(c, o, f.id, a),
          inicio: a.startsAt,
          versao: assinaturaConsulta(c.org, a),
          profissional: a.doctorName ?? "Profissional " + a.doctorId,
          local: a.placeName ?? "Unidade " + a.placeId,
        }
      : null,
  };
  await revisarAmigo(c, passo);
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    publico: null,
    fuso: o.fuso,
    vence: new Date(Date.now() + 300000).toISOString(),
    passos: [passo],
    conferidos: [],
  });
}
export async function gravarAmigo(c: ContextoPlano, p: PassoAmigo, antes: () => Promise<void>) {
  if (await requireSupportWrite())
    throw new Impedimento("Acompanhamento sem permissão de escrita.");
  const { o, id, consulta } = await revisarAmigo(c, p);
  const ctx = {
    ...o.contexto,
    contactId: p.fichaClinica,
    requestId: p.operacao,
    somenteNovoVinculo: true,
  };
  const op = operacoes[p.acao];
  await antes();
  if (op === "link_patient") {
    if (!id) throw new Impedimento(mudou);
    const dados = { contact_id: p.fichaClinica, patient_id: id };
    const r = await runDurableOperation(
      postgresJournal(createAdminClient(), c.org, p.conexao),
      {
        key: p.operacao,
        operation: op,
        targetId: "patient:" + id,
        requestHash: privateRequestHash(op, dados),
        reconciliation: { patient_id: id },
      },
      async () => {
        await linkAmigoPatient(ctx, dados);
        return { data: true };
      },
    );
    exigir(r.state === "confirmed", conferir);
    return;
  }
  let entrada;
  switch (op) {
    case "patient_create":
      entrada = { name: p.paciente };
      break;
    case "patient_update":
      entrada = { patientId: id, name: p.novoNome };
      break;
    case "attendance_status":
      entrada = { attendance_id: consulta?.remoteId, patient_id: id, status: "confirmed" };
      break;
    case "attendance_cancel":
      entrada = { id: consulta?.remoteId };
      break;
    case "attendance_reschedule":
      if (!p.vaga) throw new Impedimento(mudou);
      entrada = { id: consulta?.remoteId, date: p.vaga.selecao.data + " " + p.vaga.hora };
      break;
  }
  const r = await executeAmigo(ctx, op, entrada, p.operacao);
  exigir(r.state === "confirmed" && !r.uncertain, conferir);
}
export async function conferirAmigo(c: ContextoPlano, p: PassoAmigo) {
  const o = await origem(c, p.acao);
  const f = await fichaClinica(c, p.responsavel);
  exigir(
    o.conexao === p.conexao &&
      o.fuso === p.fuso &&
      f.id === p.fichaClinica &&
      assinaturaFicha(c, f) === p.assinaturaFicha,
    conferir,
  );
  const { data: recibo } = await createAdminClient()
    .from("amigo_operations")
    .select("result,updated_at,target_id")
    .eq("organization_id", c.org)
    .eq("connection_id", o.conexao)
    .eq("key", p.operacao)
    .eq("operation", operacoes[p.acao])
    .eq("state", "confirmed")
    .maybeSingle()
    .throwOnError();
  if (!recibo?.updated_at) throw new Impedimento(conferir);
  const { id } = await pacienteVinculado(c, o, f.id, p.novoNome ?? p.paciente);
  if (p.acao === "cadastrar_paciente") exigir(recibo.result?.data?.id === id, conferir);
  else exigir(identidade(c, o, id) === p.identidade, conferir);
  if (p.consulta) {
    const a = await atendimento(c, p, o, id, true);
    exigir(recibo.target_id === "attendance:" + a.remoteId, conferir);
  } else if (p.acao !== "cadastrar_paciente")
    exigir(recibo.target_id === "patient:" + id, conferir);
  return { id: p.operacao, versao: recibo.updated_at as string };
}
