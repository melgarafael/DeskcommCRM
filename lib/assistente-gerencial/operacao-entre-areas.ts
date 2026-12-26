import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { acesso, Impedimento, mudou, parede, unico, type ContextoPlano } from "./preparar-plano";
import type { Passo, PedidoDePlano } from "./plano";
import { chaveDoPasso } from "./assinatura-do-plano";
import { operacoes } from "./operacoes-revisaveis";

type Pedido = PedidoDePlano["passos"][number];
type Operacao = Extract<Passo, { tipo: "reservar" | "nota_interna" | "setor_da_conversa" }>;
type Acao = Extract<Pedido, { tipo: Operacao["tipo"] }>;

export const consultaOperacional = z.discriminatedUnion("area", [
  z.strictObject({ area: z.enum(["equipe", "setores", "tipos", "operacoes"]) }),
  z.strictObject({
    area: z.literal("horarios"),
    agendamento: z.string().trim().min(2).max(200),
    responsavel: z.string().trim().min(2).max(200).nullable(),
    dia: z.iso.date(),
  }),
]);
export async function consultarOperacao(
  c: ContextoPlano,
  q: z.infer<typeof consultaOperacional>,
  fuso?: string,
) {
  if (q.area === "operacoes") {
    const permitidas = [];
    for (const op of operacoes) {
      try {
        for (const recurso of op.recursos) await acesso(c, recurso);
        if (
          op.id === "setor_da_conversa" &&
          !(await (await import("./fila-do-operador")).setoresAtivos(c)).length
        )
          continue;
        permitidas.push({ tipo: op.id, nome: op.nome });
      } catch (e) {
        if (!(e instanceof Impedimento)) throw e;
      }
    }
    return { operacoes: permitidas };
  }
  if (q.area === "equipe")
    return {
      nomes: (await (await import("./fila-do-operador")).membrosDaEquipe(c))
        .map((m) => m.full_name)
        .filter(Boolean),
    };
  if (q.area === "setores")
    return {
      setores: (await (await import("./fila-do-operador")).setoresAtivos(c)).map((s) => s.name),
    };
  await acesso(c, "agenda");
  await acesso(c, "calendar_event_types");
  if (q.area === "horarios") {
    if (!fuso) throw new Impedimento("Informe os contatos e confira o fuso da aba.");
    const seguinte = new Date(Date.parse(q.dia) + 86400000).toISOString().slice(0, 10);
    const { consultarTipo } = await import("./reserva-do-operador");
    return consultarTipo(
      c,
      q.agendamento,
      { de: parede(q.dia, "00:00", fuso), ate: parede(seguinte, "00:00", fuso) },
      q.responsavel ?? undefined,
    );
  }
  const { data } = await c.db
    .from("calendar_event_types")
    .select("name,duration_minutes,requires_confirmation")
    .eq("organization_id", c.org)
    .eq("is_active", true)
    .order("name")
    .limit(31)
    .throwOnError();
  return { tipos: data.slice(0, 30), parcial: data.length > 30 };
}

export function ordenarOperacoes(pedidos: Pedido[], quantidade: number) {
  if (pedidos.some((p) => p.tipo === "reservar") && quantidade !== 1)
    throw new Impedimento("Escolha um contato por reserva de horário.");
  for (const tipo of ["reservar", "nota_interna", "setor_da_conversa"]) {
    if (pedidos.filter((p) => p.tipo === tipo).length > 1)
      throw new Impedimento("Há passos repetidos. Revise o pedido.");
  }
  // O setor pode redistribuir a conversa. Execute a nota antes de mudar o acesso.
  const lista = pedidos.filter((p) => p.tipo !== "setor_da_conversa");
  const negocios = lista.filter((p) => p.tipo === "negocio");
  if (negocios.length === 1) {
    const i = lista.findIndex((p) => p.tipo === "tarefa");
    if (i >= 0 && lista.indexOf(negocios[0]!) > i) {
      lista.splice(lista.indexOf(negocios[0]!), 1);
      lista.splice(i, 0, negocios[0]!);
    }
  } else if (negocios.length > 1 && lista.some((p) => p.tipo === "tarefa")) {
    throw new Impedimento("Escolha um único funil para vincular as tarefas de cada contato.");
  }
  return [...lista, ...pedidos.filter((p) => p.tipo === "setor_da_conversa")];
}
export async function resolverResponsavel(c: ContextoPlano, nome: string) {
  const { membrosDaEquipe } = await import("./fila-do-operador");
  const m = unico(
    (await membrosDaEquipe(c)).filter(
      (m) => m.full_name?.trim().localeCompare(nome, "pt-BR", { sensitivity: "accent" }) === 0,
    ),
    "Identifique um único responsável ativo na equipe.",
  );
  return { id: m.user_id, nome: m.full_name! };
}
async function setorPorNome(c: ContextoPlano, nome: string) {
  const { setoresAtivos } = await import("./fila-do-operador");
  const setores = await setoresAtivos(c);
  return {
    setores,
    alvo: unico(
      setores.filter((s) => s.name.localeCompare(nome, "pt-BR", { sensitivity: "accent" }) === 0),
      "Confira o nome do setor disponível nesta empresa.",
    ),
  };
}
export async function prepararDaEquipe(
  c: ContextoPlano,
  contato: Operacao["contato"],
  q: Acao,
  fuso: string,
): Promise<Operacao> {
  if (q.tipo === "reservar") {
    const { prepararReserva } = await import("./reserva-do-operador");
    return prepararReserva(c, contato, q.agendamento, q.responsavel, parede(q.dia, q.hora, fuso));
  }
  const { conversaDoContato } = await import("./fila-do-operador");
  const conv = await conversaDoContato(c, contato.id);
  const base = {
    contato,
    id: conv.id,
    versao: conv.updated_at,
    setor: conv.sector_id,
    dono: conv.assigned_to_user_id,
  };
  if (q.tipo === "nota_interna") {
    await acesso(c, "conversation_notes");
    return {
      ...base,
      tipo: q.tipo,
      texto: q.texto,
      operacao: chaveDoPasso(c.org, "nota_interna", [c.usuario, conv.id, q.texto]),
    };
  }
  const { alvo, setores } = await setorPorNome(c, q.setor);
  if (alvo.id === base.setor) throw new Impedimento("A conversa já está com o destino solicitado.");
  return {
    ...base,
    tipo: q.tipo,
    destino: alvo.id,
    nomeSetor: alvo.name,
    setorAnterior: setores.find((s) => s.id === base.setor)?.name ?? null,
    operacao: randomUUID(),
  };
}
export async function revisarDaEquipe(c: ContextoPlano, p: Operacao, incerto: boolean) {
  if (p.tipo === "reservar") {
    await acesso(c, "agenda");
    await acesso(c, "calendar_event_types");
    if (!incerto) await (await import("./reserva-do-operador")).revisarReserva(c, p);
    return;
  }
  const { conversaDoContato } = await import("./fila-do-operador");
  const x = await conversaDoContato(c, p.contato.id);
  if (
    x.id !== p.id ||
    (!incerto &&
      (x.sector_id !== p.setor || x.assigned_to_user_id !== p.dono || x.updated_at !== p.versao))
  )
    throw new Impedimento(mudou);
  if (p.tipo === "nota_interna") await acesso(c, "conversation_notes");
  else if ((await setorPorNome(c, p.nomeSetor)).alvo.id !== p.destino) throw new Impedimento(mudou);
  return x;
}
async function nota(c: ContextoPlano, p: Extract<Operacao, { tipo: "nota_interna" }>) {
  const { data } = await c.db
    .from("conversation_notes")
    .select("body,created_at")
    .eq("organization_id", c.org)
    .eq("conversation_id", p.id)
    .eq("created_by_user_id", c.usuario)
    .eq("id", p.operacao)
    .maybeSingle()
    .throwOnError();
  if (data && data.body !== p.texto) throw new Impedimento(mudou);
  return data;
}
export async function executarDaEquipe(
  c: ContextoPlano,
  p: Operacao,
  confirmado: boolean,
  origem: string,
  antes: () => Promise<void>,
) {
  if (p.tipo === "reservar") {
    const { gravarReserva, localizarReserva } = await import("./reserva-do-operador");
    return confirmado ? gravarReserva(c, p, antes) : (await localizarReserva(c, p)).id;
  }
  if (!confirmado) return p.operacao;
  await revisarDaEquipe(c, p, false);
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  if (p.tipo === "nota_interna") {
    if (await nota(c, p)) return p.operacao;
    const { POST } = await import("@/app/api/v1/conversations/[id]/notes/route");
    await antes();
    const req = new NextRequest(new URL("/api/v1/conversations/" + p.id + "/notes", origem), {
      method: "POST",
      body: JSON.stringify({ body: p.texto }),
    });
    const r = await POST(req, {
      params: Promise.resolve({ id: p.id }),
      revisao: { org: c.org, usuario: c.usuario, operacao: p.operacao },
    });
    if (!r.ok && !(await nota(c, p))) throw new Impedimento(mudou);
  } else {
    const { definirSetorDaConversa } = await import("@/lib/atendimento/setor-da-conversa");
    const { createAdminClient } = await import("@/lib/supabase/admin");
    await antes();
    const r = await definirSetorDaConversa({
      db: c.db,
      admin: createAdminClient(),
      organizationId: c.org,
      conversationId: p.id,
      sectorId: p.destino,
      origem: "manual",
      ator: { tipo: "user", userId: c.usuario },
      requestId: p.operacao,
      revisao: { ficha: p.contato.id, dono: p.dono, setor: p.setor, versao: p.versao },
    });
    if (!r.ok || !r.mudou) throw new Impedimento(mudou);
  }
  return p.operacao;
}
export async function conferirDaEquipe(c: ContextoPlano, p: Operacao, id: string) {
  if (p.tipo === "reservar")
    return (await import("./reserva-do-operador")).conferirReserva(c, p, id);
  const x = await revisarDaEquipe(c, p, true);
  if (id !== p.operacao) throw new Impedimento(mudou);
  if (p.tipo === "nota_interna") {
    const n = await nota(c, p);
    if (!n) throw new Impedimento(mudou);
    return { id, versao: n.created_at };
  }
  if (x?.sector_id !== p.destino) throw new Impedimento(mudou);
  const { reciboDaOperacao } = await import("./recibo-do-operador");
  const rec = await reciboDaOperacao(
    c,
    p.operacao,
    "conversation",
    "conversation.sector_changed",
    p.id,
  );
  return { id, versao: rec.versao };
}
