import { z } from "zod";
import { audit } from "@/lib/audit";
import { guardServiceEffect, currentExecutionBoundary } from "@/lib/atendimento/fronteira-server";
import { triggerHandoff } from "@/lib/ai/handoff/orchestrator";
import { isValidCpf } from "@/lib/legal/perfil-do-pais";
import type { McpContext } from "@/lib/mcp/types";
import {
  agendaDeLeitura,
  agendaSchema,
  agoraNaClinica,
  conferirSelecaoFeegow,
  escolha,
  HorarioFeegowRecusado,
  selecaoAgenda,
} from "./cliente";
import { apiDaConexao, bancoFeegow, carregarConexao, feegowLigado } from "./conexao";

export const pedidoFeegow = escolha.extend({
  contact_id: z.uuid(),
  connection_id: z.uuid(),
  nascimento: z.iso.date(),
  selecao: selecaoAgenda.optional(),
  novo_paciente: z
    .strictObject({
      nome: z.string().trim().min(3).max(200),
      cpf: z
        .string()
        .regex(/^\d{11}$/)
        .refine(isValidCpf),
    })
    .optional(),
});

const revisar = {
  error: "feegow_revisao",
  mensagem: "A recepção precisa conferir o pedido no Feegow antes de uma nova tentativa.",
};
const outraVaga = {
  error: "feegow_vaga_indisponivel",
  mensagem: "Consulte novamente e ofereça outro horário.",
};
const comprovante = (id: string, protocolo: number, data: string, horario: string) => ({
  marcado: true,
  fonte: "feegow",
  recibo_feegow: id,
  protocolo_feegow: protocolo,
  data,
  horario,
});

export async function telefoneDoContato(ctx: McpContext, db: ReturnType<typeof bancoFeegow>) {
  if (!ctx.contatoDoTurno) return null;
  return telefoneDaFicha(ctx.organizationId, ctx.contatoDoTurno, db);
}

async function telefoneDaFicha(org: string, contato: string, db: ReturnType<typeof bancoFeegow>) {
  const { data, error } = await db
    .from("contacts")
    .select("phone_number")
    .eq("organization_id", org)
    .eq("id", contato)
    .eq("is_anonymized", false)
    .eq("kind", "person")
    .maybeSingle();
  const telefone =
    typeof data?.phone_number === "string" ? data.phone_number.replace(/\D/g, "") : "";
  return !error && /^55\d{10,11}$/.test(telefone) ? telefone.slice(2) : null;
}

async function encaminhar(ctx: McpContext | Recepcao) {
  if ("revisao" in ctx) return revisar;
  if (!ctx.conversaDoTurno || !ctx.contatoDoTurno) return revisar;
  try {
    await guardServiceEffect();
    const passagem = await triggerHandoff({
      serviceBoundary: currentExecutionBoundary() ?? undefined,
      conversationId: ctx.conversaDoTurno,
      organizationId: ctx.organizationId,
      reason: "low_confidence",
      origem: "runtime_nativo",
      declarado: {
        tentativas: [{ o_que: "Agendar no Feegow", desfecho: "O pedido precisa de conferência." }],
      },
      metadata: { integration: "feegow" },
    });
    return { ...revisar, encaminhado: passagem.triggered };
  } catch {
    return revisar;
  }
}

type Pedido = z.infer<typeof pedidoFeegow>;

async function localizarOuCadastrar(
  db: ReturnType<typeof bancoFeegow>,
  api: Awaited<ReturnType<typeof apiDaConexao>>,
  ctx: McpContext | Recepcao,
  pedido: Pedido,
  telefone: string,
) {
  const novo = pedido.novo_paciente;
  const existente = await api.paciente(telefone, pedido.nascimento, novo?.cpf);
  if (existente || !novo) return existente;

  // CPF conhecido ou telefone compartilhado exigem a recepção.
  const [cpf, numero] = await Promise.all([
    api.buscarPacientes({ tipo: "cpf", valor: novo.cpf }),
    api.buscarPacientes({ tipo: "telefone", valor: telefone }),
  ]);
  if (cpf.length || numero.length) return null;

  const chave = {
    organization_id: ctx.organizationId,
    connection_id: pedido.connection_id,
    contact_id: pedido.contact_id,
  };
  const reserva = await db.from("feegow_cadastros").insert(chave);
  if (reserva.error) return null;
  await guardServiceEffect();
  const paciente = await api.cadastrarPaciente(novo.nome, novo.cpf, pedido.nascimento, telefone);
  const salvo = await db
    .from("feegow_cadastros")
    .update({ paciente_id: paciente })
    .match(chave)
    .select("contact_id")
    .single();
  if (salvo.error || !salvo.data) return null;
  await audit({
    action: "feegow.patient_created",
    organizationId: ctx.organizationId,
    resourceType: "feegow_patient_registration",
    requestId: ctx.requestId,
  });
  return paciente;
}

// A recepção confirma na janela autenticada. Não há turno, cadastro novo ou handoff.
type Recepcao = {
  organizationId: string;
  requestId: string;
  revisao: {
    usuario: string;
    contato: string;
    recibo: string;
    paciente: number;
    valor: number;
    unidade: number;
    fuso: string;
    permissoes: readonly string[];
  };
};

export async function agendarPelaRecepcao(raw: unknown, ctx: Recepcao) {
  const entrada = pedidoFeegow.safeParse(raw);
  if (
    !entrada.success ||
    !entrada.data.selecao ||
    entrada.data.novo_paciente ||
    entrada.data.contact_id !== ctx.revisao.contato
  )
    return revisar;
  return agendar(entrada.data, ctx);
}

export async function agendarNoFeegow(raw: unknown, ctx: McpContext) {
  const entrada = pedidoFeegow.safeParse(raw);
  if (!entrada.success || entrada.data.contact_id !== ctx.contatoDoTurno) return revisar;
  return agendar(entrada.data, ctx);
}

async function agendar(pedido: Pedido, ctx: McpContext | Recepcao) {
  const revisao = "revisao" in ctx ? ctx.revisao : undefined;
  const autorizada = (atual: Awaited<ReturnType<typeof carregarConexao>>) =>
    !revisao ||
    (atual?.agenda.agente_pode_consultar &&
      atual.agenda.unidade_id === revisao.unidade &&
      atual.agenda.fuso === revisao.fuso &&
      atual.agenda.agente_profissional_id === pedido.selecao?.profissional_id &&
      revisao.permissoes.every((p) => atual.agenda.operacoes_catalogo.some((o) => p === o)));
  const { contact_id, connection_id, data, horario, selecao } = pedido;
  const org = ctx.organizationId;
  const db = bancoFeegow();
  try {
    if (!(await feegowLigado())) return revisar;
    const conexao = await carregarConexao(org, db);
    if (!conexao?.podeAgendar || conexao.id !== connection_id || !autorizada(conexao))
      return revisar;
    const agenda = z.object(agendaDeLeitura.shape).safeParse({ ...conexao.agenda, ...selecao });
    if (!agenda.success || conexao.agenda.agente_profissional_id !== agenda.data.profissional_id) {
      return {
        error: "feegow_profissional",
        mensagem: "Ofereça apenas vagas do profissional autorizado pela clínica.",
      };
    }
    const selecionada = selecaoAgenda.parse({
      local_id: agenda.data.local_id,
      procedimento_id: agenda.data.procedimento_id,
      especialidade_id: agenda.data.especialidade_id,
      profissional_id: agenda.data.profissional_id,
    });
    const chave = {
      organization_id: org,
      profissional_id: selecionada.profissional_id,
      dia: data,
      horario,
    };
    const anterior = await db
      .from("feegow_recibos")
      .select("id,contact_id,connection_id,estado,protocolo,selecao")
      .match(chave)
      .maybeSingle();
    if (anterior.error) return encaminhar(ctx);
    if (anterior.data) {
      if (revisao && anterior.data.id !== revisao.recibo) return outraVaga;
      if (anterior.data.contact_id !== contact_id || anterior.data.connection_id !== connection_id)
        return outraVaga;
      const selecaoAnterior = selecaoAgenda.safeParse(anterior.data.selecao);
      if (
        !selecaoAnterior.success ||
        Object.entries(selecionada).some(
          ([campo, valor]) => selecaoAnterior.data[campo as keyof typeof selecionada] !== valor,
        )
      )
        return encaminhar(ctx);
      return anterior.data.estado === "confirmado" && anterior.data.protocolo
        ? comprovante(anterior.data.id, anterior.data.protocolo, data, horario)
        : encaminhar(ctx);
    }
    const agora = agoraNaClinica(conexao.agenda.fuso);
    if (`${data} ${horario}` <= agora) return outraVaga;
    if (pedido.nascimento > agora.slice(0, 10)) {
      return {
        error: "feegow_nascimento",
        mensagem: "Confira a data de nascimento com o paciente.",
      };
    }
    const telefone = await telefoneDaFicha(org, contact_id, db);
    if (!telefone) return encaminhar(ctx);
    const api = await apiDaConexao(db, conexao.segredo);
    const valor = selecao
      ? (await conferirSelecaoFeegow(api, agenda.data))?.valor_centavos
      : conexao.agenda.valor_centavos;
    const consulta = agendaSchema.safeParse({ ...agenda.data, valor_centavos: valor });
    if (!consulta.success || (revisao && revisao.valor !== valor)) return encaminhar(ctx);
    const vagas = await api.vagas(agenda.data, data, data);
    if (!vagas.some((vaga) => vaga.horario === horario && (!revisao || vaga.data === data)))
      return outraVaga;

    const atual = await carregarConexao(org, db);
    if (atual?.id !== connection_id || !atual.podeAgendar || !autorizada(atual))
      return encaminhar(ctx);
    const paciente = await localizarOuCadastrar(db, api, ctx, pedido, telefone);
    if (!paciente || (revisao && paciente !== revisao.paciente)) return encaminhar(ctx);

    await guardServiceEffect();
    const reserva = await db
      .from("feegow_recibos")
      .insert({
        ...(revisao && { id: revisao.recibo }),
        ...chave,
        contact_id,
        connection_id,
        selecao: selecionada,
        fuso: agenda.data.fuso,
      })
      .select("id")
      .single();
    if (reserva.error || !reserva.data) return encaminhar(ctx);
    const reciboId = reserva.data.id;
    let protocolo: number;
    try {
      await guardServiceEffect();
      protocolo = await api.marcar(consulta.data, paciente, { data, horario });
    } catch (erro) {
      if (erro instanceof HorarioFeegowRecusado) {
        const removido = await db
          .from("feegow_recibos")
          .delete()
          .eq("organization_id", org)
          .eq("id", reciboId)
          .eq("estado", "enviando")
          .select("id")
          .single();
        if (removido.error || !removido.data) return encaminhar(ctx);
        const restantes = await api.vagas(agenda.data, data, data);
        return restantes.some((vaga) => vaga.horario === horario) ? encaminhar(ctx) : outraVaga;
      }
      await db
        .from("feegow_recibos")
        .update({ estado: "incerto" })
        .eq("organization_id", org)
        .eq("id", reciboId);
      return encaminhar(ctx);
    }
    const salvo = await db
      .from("feegow_recibos")
      .update({ estado: "confirmado", protocolo })
      .eq("organization_id", org)
      .eq("id", reciboId)
      .select("id")
      .single();
    if (salvo.error || !salvo.data) return encaminhar(ctx);
    await audit({
      action: "feegow.appointment_created",
      ...(revisao && { actorUserId: revisao.usuario }),
      organizationId: org,
      resourceType: "feegow_receipt",
      resourceId: reciboId,
      requestId: ctx.requestId,
      metadata: { protocolo },
    });
    return comprovante(reciboId, protocolo, data, horario);
  } catch {
    return encaminhar(ctx);
  }
}
