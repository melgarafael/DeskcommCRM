import "server-only";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { z } from "zod";
import { POST as encerrarCaso } from "@/app/api/v1/ai/cases/[id]/close/route";
import {
  fecharConversaHandler,
  reabrirConversaHandler,
} from "@/app/api/v1/conversations/[id]/_handler";
import { ApiError } from "@/lib/api/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { STATUS_ENCERRADOS } from "@/lib/inbox/comando-da-conversa";
import { acesso, Impedimento, mudou, type ContextoPlano } from "./preparar-plano";
import { montarRevisao } from "./plano";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { conversaVisivel } from "./fila-do-operador";
import { reciboDaOperacao } from "../recibo-do-operador";
import type { Desfecho, pedidoDesfecho } from "./desfecho-schema";

async function lerCaso(c: ContextoPlano, conversa: string, id: string) {
  await acesso(c, "agent_cases");
  const { data } = await c.db
    .from("agent_cases")
    .select("status,title,updated_at,closed_at")
    .eq("organization_id", c.org)
    .eq("conversation_id", conversa)
    .eq("id", id)
    .maybeSingle()
    .throwOnError();
  if (!data) throw new Impedimento("Confira o caso vinculado à conversa.");
  return data;
}
async function estado(c: ContextoPlano, q: z.infer<typeof pedidoDesfecho>) {
  const x = await conversaVisivel(c, q.conversa);
  if (x.is_group || !x.contact_id) throw new Impedimento("Escolha uma conversa individual.");
  const base = {
    id: x.id,
    fichaId: x.contact_id,
    pessoa: nomeDoContato(x.contacts) ?? x.channel,
    canal: x.channel,
    versao: x.updated_at,
    revisao: x.service_revision,
    estado: x.status,
    ultimaEntrada: x.last_inbound_at,
    dono: x.assigned_to_user_id,
    setor: x.sector_id,
  };
  if (q.acao === "encerrar_caso") {
    const caso = await lerCaso(c, x.id, q.caso);
    if (caso.status !== "awaiting_human")
      throw new Impedimento("Só é possível encerrar sem resposta um caso que aguarda a equipe.");
    return {
      ...base,
      efeito: {
        acao: q.acao,
        caso: q.caso,
        titulo: caso.title,
        versao: caso.updated_at,
        nota: q.nota,
      },
    };
  }
  if (STATUS_ENCERRADOS.has(x.status) !== (q.acao === "reabrir_conversa"))
    throw new Impedimento("A conversa já está na situação solicitada.");
  return { ...base, efeito: { acao: q.acao } };
}
export async function proporDesfecho(c: ContextoPlano, q: z.infer<typeof pedidoDesfecho>) {
  if (!(await catalogoDoOperador(c)).some((op) => op.id === q.acao))
    throw new Impedimento("Sem permissão para esta operação.");
  const passo: Desfecho = { tipo: "desfecho", operacao: randomUUID(), ...(await estado(c, q)) };
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    fuso: "UTC",
    publico: null,
    vence: new Date(Date.now() + 900000).toISOString(),
    passos: [passo],
    conferidos: [],
  });
}
export async function revisarDesfecho(c: ContextoPlano, p: Desfecho) {
  const atual = await estado(c, { conversa: p.id, ...p.efeito });
  if (
    atual.fichaId !== p.fichaId ||
    atual.versao !== p.versao ||
    atual.revisao !== p.revisao ||
    atual.estado !== p.estado ||
    atual.ultimaEntrada !== p.ultimaEntrada ||
    atual.dono !== p.dono ||
    atual.setor !== p.setor ||
    atual.canal !== p.canal ||
    atual.pessoa !== p.pessoa ||
    (p.efeito.acao === "encerrar_caso" &&
      (atual.efeito.versao !== p.efeito.versao || atual.efeito.titulo !== p.efeito.titulo))
  )
    throw new Impedimento(mudou);
}
export async function gravarDesfecho(c: ContextoPlano, p: Desfecho, antes: () => Promise<void>) {
  await revisarDesfecho(c, p);
  const auth = await acesso(c, "conversations");
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  const efeito = p.efeito;
  await antes();
  if (efeito.acao === "encerrar_caso") {
    const resposta = await encerrarCaso(
      new NextRequest("http://localhost/api/v1/ai/cases/" + efeito.caso + "/close", {
        method: "POST",
        body: JSON.stringify({ note: efeito.nota }),
      }),
      {
        params: Promise.resolve({ id: efeito.caso }),
        revisao: {
          org: c.org,
          usuario: c.usuario,
          operacao: p.operacao,
          conversa: p.id,
          versao: efeito.versao,
        },
      },
    );
    if (!resposta.ok)
      throw new Impedimento(
        resposta.status === 409 ? mudou : "Confira o encerramento no histórico do caso.",
      );
    return;
  }
  const ctx = {
    organization_id: c.org,
    actor: { type: "user" as const, id: c.usuario, role: auth.org.role },
    requestId: p.operacao,
  };
  try {
    if (efeito.acao === "reabrir_conversa")
      await reabrirConversaHandler(c.db, ctx, p.id, { expectedRevision: p.revisao });
    else
      await fecharConversaHandler(c.db, ctx, p.id, {
        safeClose: true,
        semPesquisa: true,
        expectedRevision: p.revisao,
        expectedStatus: p.estado,
        expectedLastInboundAt: p.ultimaEntrada,
        expectedAssignedToUserId: p.dono,
        expectedSectorId: p.setor,
        idempotencyKey: p.operacao,
      });
  } catch (e) {
    if (e instanceof ApiError && [403, 404, 409, 422].includes(e.status))
      throw new Impedimento(
        e.status === 409
          ? "A conversa mudou ou tem pendências. Confira a Inbox antes de tentar novamente."
          : "Confira o acesso à conversa.",
      );
    throw e;
  }
}
export async function conferirDesfecho(c: ContextoPlano, p: Desfecho) {
  const x = await conversaVisivel(c, p.id);
  if (x.contact_id !== p.fichaId) throw new Impedimento(mudou);
  const efeito = p.efeito;
  if (efeito.acao === "encerrar_caso") {
    const caso = await lerCaso(c, p.id, efeito.caso);
    if (caso.status !== "cancelled" || !caso.closed_at) throw new Impedimento(mudou);
    const { data } = await c.db
      .from("agent_case_events")
      .select("body")
      .eq("organization_id", c.org)
      .eq("case_id", efeito.caso)
      .eq("actor_user_id", c.usuario)
      .eq("kind", "cancelled")
      .eq("actor_kind", "human")
      .maybeSingle()
      .throwOnError();
    if (data?.body !== efeito.nota) throw new Impedimento("Confira a nota no histórico do caso.");
    return reciboDaOperacao(
      c,
      p.operacao,
      "agent_case",
      "ai.case_closed_without_reply",
      efeito.caso,
    );
  }
  const abrir = efeito.acao === "reabrir_conversa";
  if (x.service_revision <= p.revisao || x.status !== (abrir ? "open" : "closed"))
    throw new Impedimento(mudou);
  return reciboDaOperacao(
    c,
    p.operacao,
    "conversation",
    abrir ? "conversation.reopened" : "conversation.closed",
    p.id,
  );
}
