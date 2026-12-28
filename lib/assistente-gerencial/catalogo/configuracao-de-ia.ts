import "server-only";
import { dataIsoNoFuso, fusoDaOrganizacao } from "@/lib/propostas/data-no-fuso";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { POST as criarMemoria } from "@/app/api/v1/ai/memory/entries/route";
import { POST as criarMaterial } from "@/app/api/v1/ai/knowledge/sources/route";
import { chaveDoPasso } from "../assinatura-do-plano";
import { Impedimento, mudou, termo, type ContextoPlano } from "./preparar-plano";
import {
  lerRoteador,
  lerVersao,
  faltantes,
  estadoRoteador,
  estadoVersao,
  salvarVinculos,
} from "./vinculos-de-ia";
import type { Passo } from "./plano";
import type { AlvoIA, PassoIA, PedidoIA } from "./configuracao-de-ia-schema";
import { dependenciasVisiveis, telasDaConfiguracao } from "./configuracao-de-ia-schema";

const recursos = {
  material: "ai_knowledge",
  memoria: "org_memory_entry_create",
  acervo: "ai_agents",
  roteador: "ai_routers",
  canal: "channel_sessions",
} as const;
async function permitir(c: ContextoPlano, tipo: PedidoIA["tipo"] | "canal") {
  const auth = await requireRole(tipo === "acervo" || tipo === "roteador" ? "admin" : "manager", {
    requestId: c.requestId,
    resource: recursos[tipo],
  });
  if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario)
    throw new Impedimento("Sem permissão para esta operação.");
}
async function buscar(
  c: ContextoPlano,
  tabela:
    "ai_agents" | "ai_knowledge_sources" | "channel_sessions" | "ai_routers" | "org_memory_entries",
  nome: string,
) {
  if (tabela === "channel_sessions") await permitir(c, "canal");
  const porNome =
    tabela === "org_memory_entries"
      ? c.db
          .from(tabela)
          .select("id")
          .eq("organization_id", c.org)
          .ilike("title", termo(nome))
          .eq("status", "active")
      : tabela === "ai_knowledge_sources"
        ? c.db
            .from(tabela)
            .select("id")
            .eq("organization_id", c.org)
            .ilike("name", termo(nome))
            .eq("is_active", true)
        : tabela === "channel_sessions"
          ? c.db
              .from(tabela)
              .select("id")
              .eq("organization_id", c.org)
              .ilike("display_name", termo(nome))
              .is("archived_at", null)
          : tabela === "ai_agents"
            ? c.db
                .from(tabela)
                .select("id")
                .eq("organization_id", c.org)
                .ilike("name", termo(nome))
                .is("archived_at", null)
            : c.db
                .from(tabela)
                .select("id")
                .eq("organization_id", c.org)
                .ilike("name", termo(nome));
  const { data } = await porNome.limit(2).throwOnError();
  if (data.length > 1)
    throw new Impedimento("Há registros com o mesmo nome. Identifique um único destino.");
  return data[0]?.id ?? null;
}
async function alvo(
  c: ContextoPlano,
  tipo: "agente" | "material",
  nome: string,
  anteriores: Passo[],
): Promise<AlvoIA> {
  await permitir(c, tipo === "agente" ? "acervo" : "material");
  const id = await buscar(c, tipo === "agente" ? "ai_agents" : "ai_knowledge_sources", nome);
  const previsto = anteriores.flatMap((p) => {
    if (
      tipo === "material" &&
      p.tipo === "configuracao_ia" &&
      p.pedido.tipo === "material" &&
      p.pedido.nome === nome
    )
      return [p.id];
    return [];
  })[0];
  if (id && previsto && id !== previsto) throw new Impedimento(mudou);
  const destino = id ?? previsto;
  if (!destino)
    throw new Impedimento(
      "Identifique o agente ou o material existente, ou inclua sua criação no pedido.",
    );
  return { nome, id: destino, previsto: !id };
}
async function conteudo(c: ContextoPlano, p: PassoIA) {
  const q = p.pedido;
  if (q.tipo === "memoria") {
    const { data } = await c.db
      .from("org_memory_entries")
      .select("title,body,valid_until,status,created_at")
      .eq("organization_id", c.org)
      .eq("id", p.id)
      .maybeSingle()
      .throwOnError();
    if (!data) return null;
    if (
      data.title !== q.nome ||
      data.body !== q.texto ||
      data.valid_until !== q.validade ||
      data.status !== "active"
    )
      throw new Impedimento(
        "A memória existente difere do pedido. Revise a entrada antes de alterá-la.",
      );
    return data.created_at;
  }
  if (q.tipo !== "material") throw new Impedimento(mudou);
  const { data } = await c.db
    .from("ai_knowledge_sources")
    .select("name,is_active,source_type,created_at")
    .eq("organization_id", c.org)
    .eq("id", p.id)
    .maybeSingle()
    .throwOnError();
  if (!data) return null;
  const { data: itens } = await c.db
    .from("ai_faq_items")
    .select("question,answer")
    .eq("organization_id", c.org)
    .eq("knowledge_source_id", p.id)
    .order("position")
    .limit(q.itens.length + 1)
    .throwOnError();
  if (
    !data.is_active ||
    data.name !== q.nome ||
    data.source_type !== "faq" ||
    hashDoCorpo(itens) !==
      hashDoCorpo(q.itens.map((i) => ({ question: i.pergunta, answer: i.resposta })))
  )
    throw new Impedimento("O material existente difere das perguntas e respostas do pedido.");
  return data.created_at;
}
export async function prepararConfiguracao(c: ContextoPlano, q: PedidoIA, anteriores: Passo[]) {
  await permitir(c, q.tipo);
  const p: PassoIA = {
    tipo: "configuracao_ia",
    id: chaveDoPasso(c.org, q.tipo, q.nome.toLocaleLowerCase("pt-BR")),
    operacao: randomUUID(),
    pedido: q,
    agentes: [],
    materiais: [],
    canal: null,
    estadoAnterior: null,
    reaproveitar: false,
  };
  if (q.tipo === "material" || q.tipo === "memoria") {
    const id = await buscar(
      c,
      q.tipo === "material" ? "ai_knowledge_sources" : "org_memory_entries",
      q.nome,
    );
    if (id) {
      p.id = id;
      p.estadoAnterior = await conteudo(c, p);
      p.reaproveitar = true;
    }
  } else if (q.tipo === "roteador") {
    p.canal = await buscar(c, "channel_sessions", q.canal);
    if (!p.canal) throw new Impedimento("Identifique uma conexão cadastrada na empresa.");
    for (const m of q.intencoes) p.agentes.push(await alvo(c, "agente", m.agente, anteriores));
    if (
      new Set(p.agentes.map((a) => a.id)).size !== p.agentes.length ||
      new Set(q.intencoes.map((i) => i.nome)).size !== q.intencoes.length
    )
      throw new Impedimento("Escolha um nome e um agente distintos para cada intenção.");
    const id = await buscar(c, "ai_routers", q.nome);
    if (id) p.id = id;
    const atual = await lerRoteador(getRequestPool(), c.org, p.id);
    p.estadoAnterior = estadoRoteador(atual);
    p.reaproveitar = faltantes(p, atual).length === 0;
  } else {
    const agente = await alvo(c, "agente", q.nome, anteriores);
    p.id = agente.id;
    p.agentes = [agente];
    for (const m of q.materiais) p.materiais.push(await alvo(c, "material", m, anteriores));
    if (new Set(p.materiais.map((m) => m.id)).size !== p.materiais.length)
      throw new Impedimento("O mesmo material aparece duas vezes no pedido.");
    const v = await lerVersao(getRequestPool(), c.org, p.id);
    if (!v && !agente.previsto)
      throw new Impedimento("Abra um rascunho do agente antes de escolher os materiais.");
    p.estadoAnterior = estadoVersao(v);
    p.reaproveitar = !!v && p.materiais.every((m) => v.fontes.includes(m.id));
  }
  return p;
}
export async function revisarConfiguracao(c: ContextoPlano, p: PassoIA, executando = false) {
  const q = p.pedido;
  await permitir(c, q.tipo);
  if (
    q.tipo === "memoria" &&
    q.validade &&
    q.validade < dataIsoNoFuso(new Date(), await fusoDaOrganizacao(c.db, c.org))
  )
    throw new Impedimento("A validade da memória já passou.");
  for (const [alvos, tabela] of [
    [p.agentes, "ai_agents"],
    [p.materiais, "ai_knowledge_sources"],
  ] as const) {
    if (alvos.length) await permitir(c, tabela === "ai_agents" ? "acervo" : "material");
    for (const a of alvos) {
      const id = await buscar(c, tabela, a.nome);
      if (id !== a.id && (id || !a.previsto || executando)) throw new Impedimento(mudou);
    }
  }
  if (q.tipo === "roteador") {
    const id = await buscar(c, "ai_routers", q.nome);
    if (
      (id && id !== p.id) ||
      (await buscar(c, "channel_sessions", q.canal)) !== p.canal ||
      estadoRoteador(await lerRoteador(getRequestPool(), c.org, p.id)) !== p.estadoAnterior
    )
      throw new Impedimento(mudou);
  } else if (q.tipo === "acervo") {
    const v = await lerVersao(getRequestPool(), c.org, p.id);
    if (
      p.estadoAnterior
        ? estadoVersao(v) !== p.estadoAnterior
        : v && (v.versao !== 1 || v.fontes.length > 0)
    )
      throw new Impedimento(mudou);
  } else {
    const id = await buscar(
      c,
      q.tipo === "material" ? "ai_knowledge_sources" : "org_memory_entries",
      q.nome,
    );
    if (p.reaproveitar ? id !== p.id || (await conteudo(c, p)) !== p.estadoAnterior : id !== null)
      throw new Impedimento(mudou);
  }
}
export async function salvarConfiguracao(c: ContextoPlano, p: PassoIA, antes: () => Promise<void>) {
  await revisarConfiguracao(c, p, true);
  if (p.reaproveitar) return;
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  const q = p.pedido;
  if (q.tipo === "acervo" || q.tipo === "roteador") return salvarVinculos(c, p, antes);
  const ctx = {
    params: Promise.resolve({}),
    revisao: { id: p.id, empresa: c.org, usuario: c.usuario, operacao: p.operacao },
  };
  const material = q.tipo === "material";
  const corpo = material
    ? {
        name: q.nome,
        source_type: "faq",
        items: q.itens.map((i) => ({ question: i.pergunta, answer: i.resposta })),
      }
    : { title: q.nome, body: q.texto, valid_until: q.validade };
  const req = new NextRequest(
    "http://localhost/api/v1/ai/" + (material ? "knowledge/sources" : "memory/entries"),
    { method: "POST", body: JSON.stringify(corpo) },
  );
  await antes();
  const res = await (material ? criarMaterial : criarMemoria)(req, ctx);
  if (!res.ok || (await res.json()).data?.id !== p.id)
    throw new Impedimento("O CRM recusou a gravação. Confira o registro antes de repetir.");
}
export async function conferirConfiguracao(c: ContextoPlano, p: PassoIA) {
  const q = p.pedido;
  await permitir(c, q.tipo);
  let versao: string | null,
    recurso: string,
    acao: string,
    id = p.id;
  if (q.tipo === "roteador") {
    const r = await lerRoteador(getRequestPool(), c.org, p.id);
    if (!r || (!p.reaproveitar && r.is_active) || faltantes(p, r).length)
      throw new Impedimento(mudou);
    versao = r.created_at;
    recurso = "ai_router";
    acao = "ai.router_members_updated";
  } else if (q.tipo === "acervo") {
    const v = await lerVersao(getRequestPool(), c.org, p.id);
    if (!v || !p.materiais.every((m) => v.fontes.includes(m.id))) throw new Impedimento(mudou);
    versao = v.criada;
    recurso = "ai_agent_version";
    acao = "ai_agent.version_updated";
    id = v.id;
  } else {
    versao = await conteudo(c, p);
    recurso = q.tipo === "material" ? "ai_knowledge_source" : "org_memory_entries";
    acao = q.tipo === "material" ? "ai.knowledge_source_created" : "ai.org_memory_entry_created";
  }
  if (!p.reaproveitar) {
    const { data } = await createAdminClient()
      .from("api_audit_log")
      .select("created_at")
      .eq("organization_id", c.org)
      .eq("actor_user_id", c.usuario)
      .eq("resource_type", recurso)
      .eq("resource_id", id)
      .eq("request_id", p.operacao)
      .eq("action", acao)
      .maybeSingle()
      .throwOnError();
    if (!data?.created_at)
      throw new Impedimento("Confira a operação no histórico antes de repetir.");
    versao = data.created_at;
  }
  if (!versao) throw new Impedimento(mudou);
  return { id: p.id, versao: new Date(versao).toISOString() };
}
export async function consultarConfiguracao(
  c: ContextoPlano,
  tipo: PedidoIA["tipo"],
  nome: string | null,
  telas: readonly string[],
) {
  if (!telas.includes(telasDaConfiguracao[tipo]) || !dependenciasVisiveis(tipo, new Set(telas)))
    throw new Impedimento("Sem permissão para esta operação.");
  await permitir(c, tipo);
  if (tipo === "memoria") {
    const hoje = dataIsoNoFuso(new Date(), await fusoDaOrganizacao(c.db, c.org));
    const vigencia = `valid_until.is.null,valid_until.gte.${hoje}`;
    let q = c.db
      .from("org_memory_entries")
      .select("id,title,status,valid_until")
      .eq("organization_id", c.org)
      .eq("status", "active")
      .or(vigencia);
    if (nome) q = q.ilike("title", termo(nome));
    const { data } = await q.order("title").limit(20).throwOnError();
    if (nome && data.length === 1) {
      const { data: entrada } = await c.db
        .from("org_memory_entries")
        .select("title,body,status,valid_until")
        .eq("organization_id", c.org)
        .eq("id", data[0]!.id)
        .eq("status", "active")
        .or(vigencia)
        .maybeSingle()
        .throwOnError();
      return entrada ? [{ ...entrada, body: entrada.body.slice(0, 2000) }] : [];
    }
    return data.map(({ title, status, valid_until }) => ({ title, status, valid_until }));
  }
  if (tipo === "material") {
    let q = c.db
      .from("ai_knowledge_sources")
      .select("id,name,source_type,status,last_index_status,chunks_count,last_indexed_at")
      .eq("organization_id", c.org)
      .eq("is_active", true);
    if (nome) q = q.ilike("name", termo(nome));
    const { data } = await q.order("name").limit(20).throwOnError();
    return Promise.all(
      data.map(async ({ id, ...material }) => {
        if (!nome || data.length !== 1 || material.source_type !== "faq") return material;
        const { data: itens } = await c.db
          .from("ai_faq_items")
          .select("question,answer")
          .eq("organization_id", c.org)
          .eq("knowledge_source_id", id)
          .order("position")
          .limit(13)
          .throwOnError();
        return {
          ...material,
          itens: itens.slice(0, 12).map((i) => ({
            pergunta: i.question.slice(0, 300),
            resposta: i.answer.slice(0, 1600),
          })),
          parcial: itens.length > 12,
        };
      }),
    );
  }
  if (tipo === "acervo") {
    let q = c.db
      .from("ai_agents")
      .select("id,name,paused_at,published_version_id")
      .eq("organization_id", c.org)
      .is("archived_at", null);
    if (nome) q = q.ilike("name", termo(nome));
    const { data } = await q.order("name").limit(20).throwOnError();
    return Promise.all(
      data.map(async (a) => {
        const resumo = {
          nome: a.name,
          pausado: !!a.paused_at,
          publicado: !!a.published_version_id,
        };
        if (!nome || data.length !== 1) return resumo;
        const v = await lerVersao(getRequestPool(), c.org, a.id);
        if (!v) return { ...resumo, rascunho: null };
        await permitir(c, "material");
        const materiais = v.fontes.length
          ? (
              await c.db
                .from("ai_knowledge_sources")
                .select("name,is_active")
                .eq("organization_id", c.org)
                .in("id", v.fontes.slice(0, 20))
                .throwOnError()
            ).data
          : [];
        return {
          ...resumo,
          rascunho: { versao: v.versao, materiais, parcial: v.fontes.length > 20 },
        };
      }),
    );
  }
  let q = c.db.from("ai_routers").select("id,name,is_active").eq("organization_id", c.org);
  if (nome) q = q.ilike("name", termo(nome));
  const { data } = await q.order("name").limit(20).throwOnError();
  return Promise.all(
    data.map(async (r) => {
      const resumo = { nome: r.name, ativo: r.is_active };
      if (!nome || data.length !== 1) return resumo;
      await permitir(c, "acervo");
      const todos = (await lerRoteador(getRequestPool(), c.org, r.id))?.membros ?? [];
      const membros = todos.slice(0, 20);
      const agentes = membros.length
        ? (
            await c.db
              .from("ai_agents")
              .select("id,name")
              .eq("organization_id", c.org)
              .in(
                "id",
                membros.map((m) => m.agent_id),
              )
              .throwOnError()
          ).data
        : [];
      return {
        ...resumo,
        intencoes: membros.map((m) => ({
          nome: m.intent_name,
          descricao: m.intent_description,
          agente: agentes.find((a) => a.id === m.agent_id)?.name ?? null,
        })),
        parcial: todos.length > 20,
      };
    }),
  );
}
