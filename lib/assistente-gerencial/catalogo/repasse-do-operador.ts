import "server-only";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { GET as prever, POST as transferir } from "@/app/api/v1/conversations/[id]/transfer/route";
import { POST as anotar } from "@/app/api/v1/conversations/[id]/notes/route";
import { STATUS_ENCERRADOS } from "@/lib/inbox/comando-da-conversa";
import { createAdminClient } from "@/lib/supabase/admin";
import { montarRevisao } from "./plano";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { conversaVisivel, membrosDaEquipe } from "./fila-do-operador";
import { type Passo } from "./plano";
import { acesso, Impedimento, mudou, type ContextoPlano } from "./preparar-plano";

import { prepararSetor } from "./setor-do-operador";

export const pedidoDeRepasse = z.strictObject({
  conversa: z.uuid(),
  atendente: z.string().trim().min(1).max(200).nullable(),
  setor_destino: z.string().trim().min(1).max(200).nullable(),
  nota: z.string().trim().min(1).max(4096).nullable(),
});
type Repasse = Extract<Passo, { tipo: "repasse" }>;
type Nota = Extract<Passo, { tipo: "nota_interna" }>;
const previa = z.object({
  numero: z
    .object({ channel_session_id: z.uuid(), display_name: z.string().nullable() })
    .nullable(),
  negocio: z.object({ leva: z.boolean() }).nullable(),
});
async function efeitosDoRepasse(id: string, destino: string) {
  const req = new NextRequest(
    "http://localhost/api/v1/conversations/" + id + "/transfer?to_user_id=" + destino,
  );
  const res = await prever(req, { params: Promise.resolve({ id }) });
  if (!res.ok) throw new Impedimento("Não foi possível conferir os efeitos do repasse.");
  const { numero, negocio } = previa.parse((await res.json()).data);
  return {
    numero: numero?.channel_session_id ?? null,
    nomeNumero: numero ? numero.display_name : null,
    negocio: negocio ? (negocio.leva ? ("acompanha" as const) : ("fica" as const)) : null,
  };
}
export async function prepararRepasse(c: ContextoPlano, q: z.infer<typeof pedidoDeRepasse>) {
  if (!q.atendente && !q.nota && !q.setor_destino)
    throw new Impedimento("Quem deve assumir ou qual nota deve ser registrada?");
  const permitidas = new Set((await catalogoDoOperador(c)).map((o) => o.id));
  if (
    (q.atendente && !permitidas.has("repasse")) ||
    (q.nota && !permitidas.has("nota_interna")) ||
    (q.setor_destino && !permitidas.has("setor_da_conversa"))
  )
    throw new Impedimento("Sem permissão para esta operação.");
  const conv = await conversaVisivel(c, q.conversa);
  const base = {
    id: conv.id,
    ficha: conv.contact_id,
    pessoa: nomeDoContato(conv.contacts) ?? conv.channel,
    setor: conv.sector_id,
    dono: conv.assigned_to_user_id,
    versao: conv.updated_at,
  };
  const passos: Passo[] = [];
  let destino: string | null = null;
  if (q.atendente) {
    if (STATUS_ENCERRADOS.has(conv.status))
      throw new Impedimento("O atendimento já está encerrado.");
    const membros = (await membrosDaEquipe(c)).filter(
      (m) => m.full_name?.localeCompare(q.atendente!, "pt-BR", { sensitivity: "accent" }) === 0,
    );
    if (membros.length !== 1)
      throw new Impedimento(
        "Não identifiquei um único atendente ativo com esse nome. Confira a equipe.",
      );
    const escolhido = membros[0]!;
    if (escolhido.user_id !== base.dono) {
      destino = escolhido.user_id;
      passos.push({
        tipo: "repasse",
        ...base,
        operacao: randomUUID(),
        destino,
        atendente: escolhido.full_name!,
        donoAnterior: base.dono ? conv.assigned_to_user_name || null : null,
        ...(await efeitosDoRepasse(base.id, destino)),
      });
    }
  }
  if (q.nota) {
    await acesso(c, "conversation_notes");
    passos.push({
      tipo: "nota_interna",
      ...base,
      operacao: randomUUID(),
      texto: q.nota,
      aposRepasse: destino,
    });
  }
  if (q.setor_destino) {
    if (STATUS_ENCERRADOS.has(conv.status))
      throw new Impedimento("O atendimento já está encerrado.");
    const setor = await prepararSetor(c, base, q.setor_destino, destino);
    if (setor.destino !== base.setor) passos.push(setor);
  }
  if (!passos.length) throw new Impedimento("A conversa já está com o destino solicitado.");
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    vence: new Date(Date.now() + 900000).toISOString(),
    publico: null,
    fuso: "UTC",
    via_catalogo: true,
    passos,
    conferidos: [],
  });
}
export async function revisarAtendimento(
  c: ContextoPlano,
  p: Repasse | Nota,
  incerto: boolean,
  proximo: boolean,
) {
  const conv = await conversaVisivel(c, p.id);
  if (conv.contact_id !== p.ficha) throw new Impedimento(mudou);
  if (p.tipo === "nota_interna") await acesso(c, "conversation_notes");
  else await acesso(c, "team");
  if (incerto) return;
  if (p.tipo === "nota_interna" && p.aposRepasse && proximo) {
    if (conv.assigned_to_user_id !== p.aposRepasse || conv.sector_id !== p.setor)
      throw new Impedimento(mudou);
    return;
  }
  if (
    conv.updated_at !== p.versao ||
    conv.assigned_to_user_id !== p.dono ||
    conv.sector_id !== p.setor
  )
    throw new Impedimento(mudou);
  if (p.tipo === "repasse") {
    const membro = (await membrosDaEquipe(c)).find((m) => m.user_id === p.destino);
    if (membro?.full_name !== p.atendente || STATUS_ENCERRADOS.has(conv.status))
      throw new Impedimento(mudou);
    const atual = await efeitosDoRepasse(p.id, p.destino);
    if (
      atual.numero !== p.numero ||
      atual.nomeNumero !== p.nomeNumero ||
      atual.negocio !== p.negocio
    )
      throw new Impedimento(mudou);
  }
}
export async function executarAtendimento(
  c: ContextoPlano,
  p: Repasse | Nota,
  origem: string,
  antes: () => Promise<void>,
) {
  await revisarAtendimento(c, p, false, true);
  await antes();
  const base = {
    params: Promise.resolve({ id: p.id }),
    revisao: { org: c.org, usuario: c.usuario, operacao: p.operacao },
  };
  const rota = p.tipo === "repasse" ? "transfer" : "notes";
  const req = new NextRequest(new URL("/api/v1/conversations/" + p.id + "/" + rota, origem), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(p.tipo === "repasse" ? { to_user_id: p.destino } : { body: p.texto }),
  });
  const res =
    p.tipo === "repasse"
      ? await transferir(req, {
          ...base,
          revisao: { ...base.revisao, dono: p.dono, destino: p.destino },
        })
      : await anotar(req, base);
  if (!res.ok)
    throw new Impedimento(
      res.status === 409
        ? mudou
        : "O CRM não confirmou a operação. Confira o histórico da conversa.",
    );
}
export async function conferirAtendimento(c: ContextoPlano, p: Repasse | Nota) {
  const conv = await conversaVisivel(c, p.id);
  if (conv.contact_id !== p.ficha) throw new Impedimento(mudou);
  if (p.tipo === "nota_interna") {
    await acesso(c, "conversation_notes");
    const { data } = await c.db
      .from("conversation_notes")
      .select("body,created_at")
      .eq("organization_id", c.org)
      .eq("conversation_id", p.id)
      .eq("created_by_user_id", c.usuario)
      .eq("id", p.operacao)
      .maybeSingle()
      .throwOnError();
    if (!data || data.body !== p.texto) throw new Impedimento(mudou);
    return { id: p.operacao, versao: data.created_at };
  }
  // O recibo nativo carrega o request_id desta revisão. Só é lido depois da visibilidade na Inbox.
  if (conv.assigned_to_user_id !== p.destino) throw new Impedimento(mudou);
  const { data } = await createAdminClient()
    .from("event_log")
    .select("created_at")
    .eq("organization_id", c.org)
    .eq("entity_kind", "conversation")
    .eq("entity_id", p.id)
    .eq("event_type", "conversation.transferred")
    .eq("metadata->>request_id", p.operacao)
    .eq("payload->>transferred_by", c.usuario)
    .eq("payload->>assigned_to_user_id", p.destino)
    .maybeSingle()
    .throwOnError();
  if (!data)
    throw new Impedimento("O CRM não confirmou a operação. Confira o histórico da conversa.");
  return { id: p.operacao, versao: data.created_at };
}
