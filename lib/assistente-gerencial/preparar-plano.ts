import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { instanteDe, partesNoFuso } from "@/lib/agenda/fuso";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { requireRole } from "@/lib/auth/require-role";
import type { Database } from "@/lib/database.types";
import { createClient } from "@/lib/supabase/server";
import { geracoesDoPlano } from "./chaves-de-criacao";
import { assinarPlano } from "./assinatura-do-plano";
import type { PedidoDePlano, Passo } from "./plano";

export type ContextoPlano = {
  arquivo?: File;
  org: string;
  usuario: string;
  requestId: string;
  db: SupabaseClient<Database>;
};
type Comercial = Extract<Passo, { tipo: "negocio" }>;
type Troca = Extract<Passo, { tipo: "regra" }>;
export class Impedimento extends Error {}
export const mudou = "Os dados mudaram. Peça uma nova revisão.";
export async function acesso(c: ContextoPlano, resource: string) {
  const auth = await requireRole("manager", { requestId: c.requestId, resource });
  if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario)
    throw new Impedimento("Sem permissão para esta operação.");
  return auth;
}
export function termo(v: string) {
  if (v.includes("*")) throw new Impedimento("Informe o nome sem asteriscos.");
  return v.replace(/[\\%_]/g, (m) => "\\" + m);
}
export function unico<T>(dados: T[], erro: string) {
  if (dados.length !== 1) throw new Impedimento(erro);
  return dados[0]!;
}
export function parede(dia: string, hora: string, fuso: string) {
  const p = {
    ano: Number(dia.slice(0, 4)),
    mes: Number(dia.slice(5, 7)),
    dia: Number(dia.slice(8)),
    hora: Number(hora.slice(0, 2)),
    minuto: Number(hora.slice(3)),
  };
  const instante = instanteDe(p, fuso),
    volta = partesNoFuso(instante, fuso);
  if (volta.dia !== p.dia || volta.hora !== p.hora || volta.minuto !== p.minuto)
    throw new Impedimento("Escolha outro prazo no futuro.");
  return instante.toISOString();
}

export async function selecionar(
  c: ContextoPlano,
  grupo: NonNullable<PedidoDePlano["publico"]>,
  fuso: string,
) {
  await acesso(c, "contacts");
  function busca() {
    return c.db
      .from("contacts")
      .select("id,name,display_name,updated_at")
      .eq("organization_id", c.org)
      .eq("is_personal", false)
      .eq("is_anonymized", false)
      .is("is_merged_into", null);
  }
  const alvos: Comercial["contato"][] = [];
  if (grupo.por === "nomes") {
    for (const nome of grupo.nomes) {
      // Igualdade de nome sem curinga. Nunca escolher o primeiro homônimo.
      const { data } = await busca().ilike("name", termo(nome)).limit(2).throwOnError();
      const alvo = unico(data, "Não identifiquei um único contato. Confira o nome no cadastro.");
      alvos.push({ id: alvo.id, nome: nomeDoContato(alvo) ?? "", versao: alvo.updated_at });
    }
  } else {
    let consulta = busca().contains("tags", [grupo.etiqueta]);
    if (grupo.dia_do_cadastro) {
      const dia = grupo.dia_do_cadastro;
      const seguinte = new Date(Date.parse(dia) + 86400000).toISOString().slice(0, 10);
      consulta = consulta
        .gte("created_at", parede(dia, "00:00", fuso))
        .lt("created_at", parede(seguinte, "00:00", fuso));
    }
    const { data } = await consulta.order("id").limit(5).throwOnError();
    for (const p of data)
      alvos.push({
        id: p.id,
        nome: nomeDoContato(p) ?? "",
        versao: p.updated_at,
      });
  }
  if (
    !alvos.length ||
    alvos.length > 4 ||
    alvos.some((p) => !p.nome.trim()) ||
    new Set(alvos.map((p) => p.nome.trim().toLowerCase())).size !== alvos.length
  )
    throw new Impedimento("Refine a seleção para até quatro contatos distintos e identificáveis.");
  return alvos;
}

export async function semDisparo(c: ContextoPlano, eventos: string[], novoNegocio = false) {
  await acesso(c, "automation_rules");
  const { data } = await c.db
    .from("automation_rules")
    .select("id")
    .eq("organization_id", c.org)
    .eq("is_active", true)
    .in("trigger_event", eventos)
    .limit(1)
    .throwOnError();
  const aviso = "Há outra rotina que pode disparar. Revise o alcance pela tela.";
  if (data.length) throw new Impedimento(aviso);
  if (novoNegocio) {
    await acesso(c, "followup_flows");
    const f = await c.db
      .from("followup_flow_pointers")
      .select("id")
      .eq("organization_id", c.org)
      .eq("status", "active")
      .in("trigger_config->>kind", ["lead_created", "stage_change"])
      .limit(1)
      .throwOnError();
    if (f.data.length) throw new Impedimento(aviso);
  }
}
export async function negocio(
  c: ContextoPlano,
  contato: Comercial["contato"],
  pedido: Extract<PedidoDePlano["passos"][number], { tipo: "negocio" }>,
): Promise<Comercial> {
  await acesso(c, "crm_leads");
  await acesso(c, "pipelines");
  const { data } = await c.db
    .from("crm_pipelines")
    .select("id,name,updated_at")
    .eq("organization_id", c.org)
    .eq("is_archived", false)
    .ilike("name", termo(pedido.funil))
    .limit(2)
    .throwOnError();
  const f = unico(data, "Qual é o nome exato do funil?");
  const abertos = await c.db
    .from("crm_leads")
    .select("id,stage_id,title,updated_at")
    .eq("organization_id", c.org)
    .eq("pipeline_id", f.id)
    .eq("contact_id", contato.id)
    .eq("status", "open")
    .limit(2)
    .throwOnError();
  if (abertos.data.length > 1)
    throw new Impedimento("Há mais de um negócio aberto. Revise no funil.");
  const anterior = abertos.data[0];
  let etapas = c.db
    .from("crm_stages")
    .select("id,name,agent_id,updated_at")
    .eq("organization_id", c.org)
    .eq("pipeline_id", f.id)
    .eq("is_archived", false)
    .eq("is_lost", false)
    .eq("is_won", false);
  if (pedido.etapa) etapas = etapas.ilike("name", termo(pedido.etapa));
  else if (anterior) etapas = etapas.eq("id", anterior.stage_id);
  const lista = await etapas
    .order("position")
    .order("id")
    .limit(pedido.etapa ? 2 : 1)
    .throwOnError();
  const e = unico(lista.data, "Qual etapa aberta do funil devo usar?");
  if (anterior && e.id !== anterior.stage_id)
    throw new Impedimento("Já há um negócio em outra etapa. Revise no funil.");
  if (!anterior) {
    if (e.agent_id)
      throw new Impedimento("Há outra rotina que pode disparar. Revise o alcance pela tela.");
    await semDisparo(c, ["lead.created", "lead.stage_changed"], true);
  }
  return {
    tipo: "negocio",
    contato,
    funil: { id: f.id, nome: f.name, versao: f.updated_at },
    etapa: { id: e.id, nome: e.name, versao: e.updated_at },
    titulo: anterior?.title ?? pedido.titulo,
    existente: anterior
      ? { id: anterior.id, nome: anterior.title, versao: anterior.updated_at }
      : null,
  };
}

const etiqueta = z
  .string()
  .min(2)
  .max(100)
  .refine((v) => v === v.trim() && !/[{}]/.test(v));
export const regraInterna = z.object({
  trigger_event: z.literal("lead.created"),
  trigger_config: z.strictObject({}),
  conditions: z.tuple([
    z.strictObject({
      field: z.literal("contact.tags"),
      op: z.literal("contains"),
      value: etiqueta,
    }),
  ]),
  actions: z.tuple([
    z.strictObject({
      type: z.literal("add_tag"),
      config: z.strictObject({ destino: z.literal("contato"), tags: z.tuple([etiqueta]) }),
    }),
  ]),
});
export async function conferirRegra(
  c: ContextoPlano,
  ativa: boolean,
  alvo: { id: string } | { nome: string },
) {
  await acesso(c, "automation_rules");
  const q = c.db
    .from("automation_rules")
    .select("id,name,is_active,updated_at,trigger_event,trigger_config,conditions,actions")
    .eq("organization_id", c.org);
  const { data } = await (
    "id" in alvo ? q.eq("id", alvo.id) : q.ilike("name", "%" + termo(alvo.nome) + "%")
  )
    .limit(2)
    .throwOnError();
  const r = unico(data, "Qual é o nome da regra que devo revisar?");
  const conteudo = regraInterna.safeParse(r);
  if (!conteudo.success) {
    const { revisarRegraDeTarefa } = await import("./ativacao-com-tarefa");
    const passo = await revisarRegraDeTarefa(c, r, ativa);
    if (!passo)
      throw new Impedimento("Confira as ações e condições desta regra no editor de automações.");
    return { passo, atual: r.is_active };
  }
  if (ativa) await semDisparo(c, ["contact.tag_added", "contact.updated"]);
  const passo: Troca = {
    tipo: "regra",
    id: r.id,
    nome: r.name,
    versao: r.updated_at,
    ativa,
    entrada: conteudo.data.conditions[0].value,
    saida: conteudo.data.actions[0].config.tags[0],
  };
  return { passo, atual: r.is_active };
}

export async function proporPlano(
  org: string,
  usuario: string,
  requestId: string,
  caminho: string,
  fuso: string | undefined,
  pedido: PedidoDePlano,
) {
  try {
    const c: ContextoPlano = { org, usuario, requestId, db: await createClient() };
    const passos: Exclude<Passo,{tipo:"catalogo"}>[] = [];
    const troca = pedido.passos.find((p) => p.tipo === "regra");
    if (troca) {
      if (pedido.passos.length !== 1 || pedido.publico)
        throw new Impedimento("Revise a mudança da regra separadamente.");
      const id = z.uuid().safeParse(/^\/app\/webhooks\/automacoes\/([^/]+)\/?$/.exec(caminho)?.[1]);
      if (!troca.nome && !id.success)
        throw new Impedimento("Qual é o nome da regra que devo revisar?");
      const { passo, atual } = await conferirRegra(
        c,
        troca.ativa,
        troca.nome ? { nome: troca.nome } : { id: id.data! },
      );
      if (atual === troca.ativa) throw new Impedimento("A regra já está no estado pedido.");
      passos.push(passo);
    } else {
      if (!pedido.publico || !fuso)
        throw new Impedimento("Informe os contatos e confira o fuso da aba.");
      new Intl.DateTimeFormat(undefined, { timeZone: fuso });
      const alvos = await selecionar(c, pedido.publico, fuso);
      if (alvos.length * pedido.passos.length > 12)
        throw new Impedimento("Reduza o plano para até doze passos.");
      const { ordenarOperacoes, prepararDaEquipe, resolverResponsavel } =
        await import("./operacao-entre-areas");
      const operacoes = ordenarOperacoes(pedido.passos, alvos.length);
      for (const contato of alvos) {
        let anterior: number | null = null;
        for (const op of operacoes) {
          if (op.tipo === "negocio") {
            anterior = passos.length;
            passos.push(await negocio(c, contato, op));
          } else if (op.tipo === "tarefa") {
            await acesso(c, "crm_tasks");
            const prazo = parede(op.dia, op.hora, fuso);
            if (Date.parse(prazo) <= Date.now())
              throw new Impedimento("Escolha outro prazo no futuro.");
            const responsavel = op.responsavel
              ? await resolverResponsavel(c, op.responsavel)
              : undefined;
            passos.push({
              tipo: "tarefa",
              contato,
              titulo: op.titulo,
              prazo,
              negocio: anterior,
              ...(responsavel && { responsavel }),
            });
          } else if (op.tipo !== "regra") {
            passos.push(await prepararDaEquipe(c, contato, op, fuso));
          }
        }
      }
    }
    // A seleção por nomes diferentes pode resolver o mesmo funil. Recusar
    // antes do primeiro efeito evita contar duas vezes o mesmo recibo.
    const chaves = passos.map((p) =>
      JSON.stringify(
        p.tipo === "negocio"
          ? [p.tipo, p.contato.id, p.funil.id]
          : p.tipo === "tarefa"
            ? [p.tipo, p.contato.id, p.negocio, p.titulo, p.prazo, p.responsavel?.id ?? usuario]
            : p.tipo === "reservar"
              ? [p.tipo, p.dono, p.inicio]
              : [p.tipo, p.tipo === "corrigir_vendedor" ? p.prova.negocio : p.id],
      ),
    );
    if (new Set(chaves).size !== passos.length)
      throw new Impedimento("Há passos repetidos. Revise o pedido.");
    return {
      plano: assinarPlano({
        org,
        usuario,
        id: randomUUID(),
        vence: new Date(Date.now() + 15 * 60000).toISOString(),
        fuso: fuso ?? "UTC",
        publico: pedido.publico,
        passos,
        geracoes: await geracoesDoPlano(c, passos),
        conferidos: [],
      }),
    };
  } catch (erro) {
    return {
      erro:
        erro instanceof Impedimento
          ? erro.message
          : "Não consegui verificar todos os dados para preparar o plano.",
    };
  }
}
