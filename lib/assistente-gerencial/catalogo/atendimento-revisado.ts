import "server-only";
import { randomUUID } from "node:crypto";
import { POST } from "@/app/api/v1/message-templates/route";
import { PATCH } from "@/app/api/v1/message-templates/[id]/route";
import { PedidoDeRespostaRevisada } from "@/lib/templates/pedido-de-resposta-revisada";
import { createTemplateSchema, updateTemplateSchema } from "@/lib/schemas/templates";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { reciboDaOperacao } from "../recibo-do-operador";
import { acesso, Impedimento, mudou, termo, type ContextoPlano } from "./preparar-plano";
import type {
  AjusteDeAtendimento,
  ConsultaDeAtendimento,
  PassoAtendimento,
} from "./atendimento-revisado-schema";
import { consultarAvisos, prepararAviso, reverAviso, gravarAviso } from "./avisos-do-aparelho";

type Modelo = Extract<PassoAtendimento["efeito"], { titulo: string }>;
type Alvo = Pick<Modelo, "titulo" | "escopo">;
export type ConsultasDeAtendimento = Map<string, { id: string; versao: string }>;
function chave(a: Alvo) {
  return JSON.stringify([a.escopo, a.titulo]);
}
async function respostas(c: ContextoPlano, escopo: Alvo["escopo"], titulo: string | null) {
  await acesso(c, "message_templates");
  let q = c.db
    .from("message_templates")
    .select("id,title,shortcut,body,mostrar_na_barra,updated_at,midias")
    .eq("organization_id", c.org);
  q = escopo === "equipe" ? q.is("owner_user_id", null) : q.eq("owner_user_id", c.usuario);
  if (titulo) q = q.ilike("title", termo(titulo));
  const { data } = await q
    .order("title")
    .limit(titulo ? 2 : 21)
    .throwOnError();
  if (titulo && data.length > 1)
    throw new Impedimento(
      "Há respostas com o mesmo título nesse grupo. Diferencie os títulos na tela.",
    );
  return data;
}
export async function consultarAtendimento(
  c: ContextoPlano,
  p: ConsultaDeAtendimento,
  refs: ConsultasDeAtendimento,
) {
  if (p.fonte === "avisos_do_aparelho") return consultarAvisos(c, p, refs);
  const lista = await respostas(c, p.escopo, p.titulo);
  if (p.titulo && lista[0])
    refs.set(chave({ escopo: p.escopo, titulo: lista[0].title }), {
      id: lista[0].id,
      versao: lista[0].updated_at,
    });
  return {
    escopo: p.escopo,
    parcial: lista.length > 20,
    respostas: lista.slice(0, 20).map((x) => ({
      titulo: x.title,
      atalho: x.shortcut,
      barra: x.mostrar_na_barra,
      tem_midia: Array.isArray(x.midias) && x.midias.length > 0,
      ...(p.titulo && { texto: x.body }),
    })),
  };
}
async function disponivel(c: ContextoPlano, e: Extract<Modelo, { acao: "criar_resposta" }>) {
  if (!createTemplateSchema.safeParse(corpo(e)).success)
    throw new Impedimento("Confira o título, o atalho e o texto da resposta rápida.");
  if ((await respostas(c, e.escopo, e.titulo)).length)
    throw new Impedimento("Esse título já existe. Deseja editar a resposta rápida?");
  if (e.atalho) {
    const { data } = await c.db
      .from("message_templates")
      .select("id")
      .eq("organization_id", c.org)
      .ilike("shortcut", termo(e.atalho))
      .limit(1)
      .throwOnError();
    if (data.length) throw new Impedimento("O atalho já está em uso. Escolha outro.");
  }
}
function corpo(e: Modelo) {
  if (e.acao === "criar_resposta")
    return {
      title: e.titulo,
      body: e.texto,
      shared: e.escopo === "equipe",
      mostrar_na_barra: e.barra,
      ...(e.atalho && { shortcut: e.atalho }),
    };
  return {
    title: e.titulo,
    body: e.texto ?? e.anterior,
    shortcut: e.atalho,
    mostrar_na_barra: e.barra ?? e.barra_anterior,
  };
}
export async function prepararAtendimento(
  c: ContextoPlano,
  p: AjusteDeAtendimento,
  refs: ConsultasDeAtendimento,
  mensagem: string,
): Promise<PassoAtendimento> {
  const base = { tipo: "configurar_atendimento" as const, operacao: randomUUID() };
  if ("canal" in p) return { ...base, ...(await prepararAviso(c, p, refs, mensagem)) };
  if (p.acao === "criar_resposta") {
    await disponivel(c, p);
    return { ...base, id: randomUUID(), versao: null, efeito: p };
  }
  const anterior = refs.get(chave(p));
  if (!anterior)
    throw new Impedimento(
      "Consulte a resposta rápida pelo título exato e pelo público antes de editar.",
    );
  const [x] = await respostas(c, p.escopo, p.titulo);
  if (!x || x.id !== anterior.id || x.updated_at !== anterior.versao || x.title !== p.titulo)
    throw new Impedimento(mudou);
  const efeito = { ...p, anterior: x.body, barra_anterior: x.mostrar_na_barra, atalho: x.shortcut };
  if ((p.texto ?? x.body) === x.body && (p.barra ?? x.mostrar_na_barra) === x.mostrar_na_barra)
    throw new Impedimento("A resposta rápida já está assim.");
  if (!updateTemplateSchema.safeParse(corpo(efeito)).success)
    throw new Impedimento("Confira a resposta rápida e suas mídias na tela.");
  return { ...base, id: x.id, versao: x.updated_at, efeito };
}
export async function revisarAtendimento(c: ContextoPlano, p: PassoAtendimento) {
  const e = p.efeito;
  if ("canal" in e) return reverAviso(c, p, e, false);
  if (e.acao === "criar_resposta") return disponivel(c, e);
  const [x] = await respostas(c, e.escopo, e.titulo);
  if (
    !x ||
    x.id !== p.id ||
    x.updated_at !== p.versao ||
    x.title !== e.titulo ||
    x.shortcut !== e.atalho ||
    x.body !== e.anterior ||
    x.mostrar_na_barra !== e.barra_anterior
  )
    throw new Impedimento(mudou);
}
export async function gravarAtendimento(
  c: ContextoPlano,
  p: PassoAtendimento,
  antes: () => Promise<void>,
) {
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  const e = p.efeito;
  if ("canal" in e) return gravarAviso(c, p, e, antes);
  await revisarAtendimento(c, p);
  const req = new PedidoDeRespostaRevisada(
    { org: c.org, usuario: c.usuario, operacao: p.operacao, id: p.id, versao: p.versao },
    corpo(e),
  );
  await antes();
  const r =
    e.acao === "criar_resposta"
      ? await POST(req)
      : await PATCH(req, { params: Promise.resolve({ id: p.id }) });
  if (!r.ok)
    throw new Impedimento(
      "Não consegui confirmar a gravação. Confira a resposta rápida antes de tentar novamente.",
    );
}
export async function conferirAtendimento(c: ContextoPlano, p: PassoAtendimento) {
  const e = p.efeito;
  if ("canal" in e) {
    await reverAviso(c, p, e, true);
    return reciboDaOperacao(
      c,
      p.operacao,
      "channel_session",
      "channel.device_messages_ignored_updated",
      p.id,
    );
  }
  const [x] = await respostas(c, e.escopo, e.titulo);
  const v = corpo(e);
  if (
    !x ||
    x.id !== p.id ||
    x.updated_at === p.versao ||
    x.title !== v.title ||
    x.body !== v.body ||
    x.shortcut !== e.atalho ||
    x.mostrar_na_barra !== v.mostrar_na_barra
  )
    throw new Impedimento(mudou);
  return reciboDaOperacao(
    c,
    p.operacao,
    "message_template",
    e.acao === "criar_resposta" ? "template.created" : "template.updated",
    p.id,
  );
}
