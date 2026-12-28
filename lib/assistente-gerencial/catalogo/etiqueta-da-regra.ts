import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { PATCH } from "@/app/api/v1/automation-rules/[id]/route";
import { evaluateConditions } from "@/lib/automation/conditions";
import { montarRevisao } from "./plano";
import { investigar, type Referencia } from "../investigar";
import {
  acesso,
  Impedimento,
  mudou,
  regraInterna,
  semDisparo,
  type ContextoPlano,
} from "./preparar-plano";
import type { pedidoDeEtiqueta, Passo } from "./plano";

type Ajuste = Extract<Passo, { tipo: "etiqueta_da_regra" }>;
const escolher = "Informe o nome da regra mostrada no diagnóstico ou abra o editor dela.";
const editor = /^\/app\/webhooks\/automacoes\/([^/]+)\/?$/;
const perfil =
  "Para trocar a etiqueta por aqui, a regra precisa ter o gatilho de negócio novo, um filtro de etiqueta do contato e uma ação de adicionar etiqueta ao contato.";

async function ler(c: ContextoPlano, id: string) {
  await acesso(c, "automation_rules");
  const { data } = await c.db
    .from("automation_rules")
    .select("name,updated_at,is_active,trigger_event,trigger_config,conditions,actions")
    .eq("organization_id", c.org)
    .eq("id", id)
    .maybeSingle()
    .throwOnError();
  if (!data) throw new Impedimento(escolher);
  const r = regraInterna.safeParse(data);
  if (!r.success) throw new Impedimento(perfil);
  return { r: r.data, nome: data.name, versao: data.updated_at, ativa: data.is_active };
}

export async function prepararEtiqueta(
  c: ContextoPlano,
  caminho: string,
  conversa: string | null,
  referencias: string[],
  pedido: z.infer<typeof pedidoDeEtiqueta>,
) {
  let id = z.uuid().safeParse(editor.exec(caminho)?.[1]).data;
  if (id && pedido.somente_com_falha) {
    const fontes: Referencia[] = [];
    await investigar(
      { ...c, caminho, conversa: null, referencia: (f) => fontes.push(f) },
      { alvo: "regra", nome: null },
    );
    if (!fontes.some((f) => f.href === caminho && f.estado === "Execução sem sucesso"))
      throw new Impedimento(escolher);
  }
  if (!id && caminho === "/app/inbox" && conversa && referencias.length) {
    const fontes: Referencia[] = [];
    await investigar(
      { ...c, caminho, conversa, referencia: (f) => fontes.push(f) },
      { alvo: "rotina", nome: null },
    );
    const ids = new Set<string>();
    for (const fonte of fontes) {
      const alvo = editor.exec(fonte.href)?.[1];
      if (!alvo) continue;
      if (
        pedido.nome &&
        fonte.nome.toLocaleLowerCase("pt-BR") !== pedido.nome.toLocaleLowerCase("pt-BR")
      )
        continue;
      if (pedido.somente_com_falha && fonte.estado !== "Execução sem sucesso") continue;
      ids.add(alvo);
    }
    const [unica] = ids;
    if (ids.size === 1 && unica && referencias.includes(unica)) id = unica;
  }
  if (!id) throw new Impedimento(escolher);
  const { r, nome, versao, ativa } = await ler(c, id);
  if (pedido.nome && nome.toLocaleLowerCase("pt-BR") !== pedido.nome.toLocaleLowerCase("pt-BR"))
    throw new Impedimento(escolher);
  const entrada = r.conditions[0].value,
    antes = r.actions[0].config.tags[0],
    depois = pedido.nova_etiqueta;
  if (entrada === depois)
    throw new Impedimento("O filtro já exige essa etiqueta. Qual etiqueta deve ser adicionada?");
  if (antes === depois) throw new Impedimento("A regra já adiciona essa etiqueta.");
  if (ativa) await semDisparo(c, ["contact.tag_added", "contact.updated"]);
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    vence: new Date(Date.now() + 900000).toISOString(),
    fuso: "UTC",
    passos: [{ tipo: "etiqueta_da_regra", id, nome, versao, ativa, entrada, antes, depois }],
    publico: null,
    conferidos: [],
  });
}
export async function editarEtiqueta(
  c: ContextoPlano,
  p: Ajuste,
  origem: string,
  antesDoEfeito: () => Promise<void>,
) {
  const { r, nome, versao, ativa } = await ler(c, p.id);
  if (
    nome !== p.nome ||
    versao !== p.versao ||
    ativa !== p.ativa ||
    r.conditions[0].value !== p.entrada ||
    r.actions[0].config.tags[0] !== p.antes
  )
    throw new Impedimento(mudou);
  if (ativa) await semDisparo(c, ["contact.tag_added", "contact.updated"]);
  await antesDoEfeito();
  const acao = r.actions[0];
  const req = new NextRequest(new URL("/api/v1/automation-rules/" + p.id, origem), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actions: [{ ...acao, config: { ...acao.config, tags: [p.depois] } }] }),
  });
  const res = await PATCH(req, {
    params: Promise.resolve({ id: p.id }),
    revisao: { empresa: c.org, usuario: c.usuario, versao: p.versao, ativa: p.ativa },
  });
  if (!res.ok)
    throw new Impedimento(
      res.status === 409 ? mudou : "Confira a regra no editor antes de repetir.",
    );
}
export async function conferirEtiqueta(c: ContextoPlano, p: Ajuste) {
  const { r, nome, versao, ativa } = await ler(c, p.id);
  if (
    nome !== p.nome ||
    ativa !== p.ativa ||
    versao === p.versao ||
    r.conditions[0].value !== p.entrada ||
    r.actions[0].config.tags[0] !== p.depois
  )
    throw new Impedimento(mudou);
  // O teste do filtro usa somente eventos novos em memória. A ação real continua no motor do CRM.
  const evento = { event_type: "lead.created", id: randomUUID() };
  if (
    !evaluateConditions(r.conditions, { event: evento, contact: { tags: [p.entrada] } }) ||
    evaluateConditions(r.conditions, {
      event: { ...evento, id: randomUUID() },
      contact: { tags: [] },
    })
  )
    throw new Impedimento(mudou);
  return { id: p.id, versao };
}
