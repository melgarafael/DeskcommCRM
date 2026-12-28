import "server-only";
import { z } from "zod";
import { avisoVisivelPara } from "@/lib/ai/inbox-destino";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { slugDaEmpresa, validarModelo } from "@/lib/propostas/modelos/validar-modelo";
import { secoesParaGravar } from "@/lib/propostas/modelos/gravacao";
import { createClient } from "@/lib/supabase/server";
import { Impedimento, mudou } from "../preparar-plano";
import type { Sessao } from "./acesso";
import type { TarefaNativa } from "./operacoes-schema";

type Modelo = Extract<TarefaNativa, { acao: "criar_modelo_proposta" }>;
type Aviso = Extract<TarefaNativa, { acao: "estado_alerta" }>;

export function documento(q: Modelo) {
  const sections = q.secoes.map((s, i) => ({
    id: "secao_" + (i + 1),
    title: s.titulo,
    body: s.texto,
    required: true,
    conditional: false,
  }));
  const section_order = sections.map((s) => s.id);
  const erros = validarModelo({
    nome: q.nome,
    descricao: null,
    sections: sections.map((s) => ({ ...s, titleEs: null, bodyEs: null })),
    sectionOrder: section_order,
  });
  if (erros.length) throw new Impedimento("Confira os títulos, textos e campos do modelo.");
  return {
    acao: "novo",
    nome: q.nome,
    sections,
    section_order,
    mostrar_itens: true,
    mostrar_condicoes: true,
  };
}

const colunas =
  "id,nome,slug,version,sections,section_order,mostrar_itens,mostrar_condicoes,is_active";
async function localizarModelo(c: Sessao, q: Modelo) {
  const db = await createClient();
  const { data } = await db
    .from("proposal_templates")
    .select(colunas)
    .eq("organization_id", c.org)
    .eq("slug", slugDaEmpresa(q.nome))
    .limit(2)
    .throwOnError();
  return data;
}
export async function prepararModeloComercial(c: Sessao, q: Modelo) {
  const novo = documento(q);
  if ((await localizarModelo(c, q)).length)
    throw new Impedimento(
      "Já existe uma versão com esse nome. Escolha outro nome ou abra os modelos de proposta.",
    );
  return { alvo: c.org, anterior: null, base: hashDoCorpo(novo) };
}
export async function conferirModeloComercial(c: Sessao, q: Modelo, id?: string) {
  const rows = await localizarModelo(c, q);
  const m = z
    .object({
      id: z.uuid(),
      nome: z.literal(q.nome),
      slug: z.literal(slugDaEmpresa(q.nome)),
      version: z.literal(1),
      is_active: z.literal(true),
      mostrar_itens: z.literal(true),
      mostrar_condicoes: z.literal(true),
      sections: z.array(z.unknown()),
      section_order: z.array(z.string()),
    })
    .safeParse(rows[0]);
  const novo = documento(q);
  if (
    rows.length !== 1 ||
    !m.success ||
    (id !== undefined && m.data.id !== id) ||
    hashDoCorpo(m.data.sections) !== hashDoCorpo(secoesParaGravar(novo.sections)) ||
    hashDoCorpo(m.data.section_order) !== hashDoCorpo(novo.section_order)
  )
    throw new Impedimento(mudou);
  return m.data;
}

export const estadosDoAlerta = { ciente: "ack", resolver: "resolved", reabrir: "open" } as const;
export async function lerAlerta(c: Sessao, q: Aviso) {
  const db = await createClient();
  const { data } = await db
    .from("agent_inbox_items")
    .select("id,title,kind,severity,status,created_at,ref_kind,ref_id,para_user_id")
    .eq("organization_id", c.org)
    .eq("title", q.titulo)
    .or(avisoVisivelPara(c.usuario))
    .limit(2)
    .throwOnError();
  const a = data[0];
  if (!a || data.length !== 1)
    throw new Impedimento("Indique o título exato de um único alerta visível.");
  return a;
}
export async function prepararAlerta(c: Sessao, q: Aviso) {
  const a = await lerAlerta(c, q);
  if (
    a.status === estadosDoAlerta[q.operacao] ||
    (a.status === "resolved" && q.operacao === "ciente")
  )
    throw new Impedimento("Confira a situação do alerta antes de mudar a marcação.");
  return { alvo: a.id, base: hashDoCorpo(a), anterior: null, valor_anterior: a.status };
}
