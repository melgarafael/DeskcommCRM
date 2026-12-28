import { ensaiarFiltros } from "./simular-filtros";
import { LIMITE_IMPLANTACAO } from "./janelas-do-plano";
import "server-only";
import { randomUUID } from "node:crypto";
import { ETAPAS_INICIAIS } from "@/lib/pipelines/pipeline-editing";
import { chaveDeNome, slugDeNome } from "@/lib/leads/stage-editing";
import { assinarPlano, chaveDoPasso } from "./assinatura-do-plano";
import { Impedimento, type ContextoPlano } from "./preparar-plano";
import { dependencias, validarFerramentasDoRascunho } from "./implantacao";
import { desenharFluxo, montarRegra } from "./desenho-da-implantacao";
import { estadoDoRecurso, localizar } from "./reler-implantacao";
import { pedidoDeImplantacao, type Recurso, type PassoEmpresa } from "./implantacao-schema";
import type { z } from "zod";

function chave(tipo: Recurso["recurso"], nome: string) {
  return tipo + ":" + nome.normalize("NFKC").trim().toLocaleLowerCase("pt-BR");
}

// Uma referência implícita exige um recurso existente, nunca autoriza criá-lo.
export function ordenarRecursos(itens: Recurso[]) {
  const mapa = new Map<string, Recurso>();
  for (const r of itens) {
    const k = chave(r.recurso, r.nome);
    if (mapa.has(k)) throw new Impedimento("Há passos repetidos. Revise o pedido.");
    mapa.set(k, r);
  }
  function incluir(r: Recurso) {
    const k = chave(r.recurso, r.nome);
    if (!mapa.has(k)) mapa.set(k, r);
  }
  for (const r of itens) {
    const funil =
      r.recurso === "agente" ? r.funil : r.recurso === "automacao" ? r.recorte?.funil : null;
    if (funil) incluir({ recurso: "funil", nome: funil, etapas_abertas: null });
    const fluxo =
      r.recurso === "agente"
        ? r.fluxo
        : r.recurso === "automacao" && r.efeito.acao === "iniciar"
          ? r.efeito.fluxo
          : null;
    if (fluxo) incluir({ recurso: "fluxo", nome: fluxo, etapas: null });
    if (r.recurso === "agente")
      for (const nome of r.materiais) incluir({ recurso: "material", nome, itens: null });
  }
  if (mapa.size > LIMITE_IMPLANTACAO)
    throw new Impedimento("O conjunto com os vínculos excede o limite de recursos por revisão.");
  const ordem = { funil: 0, material: 1, fluxo: 2, agente: 3, automacao: 4 };
  return [...mapa.values()].sort((a, b) => ordem[a.recurso] - ordem[b.recurso]);
}
export function etapasNovas(org: string, funil: string, abertas: string[]) {
  const nomes = [
    ...abertas,
    ...ETAPAS_INICIAIS.filter((e) => e.is_won || e.is_lost).map((e) => e.name),
  ];
  if (new Set(nomes.map(chaveDeNome)).size !== nomes.length)
    throw new Impedimento("Use etapas abertas distintas. Ganho e Perdido já entram no final.");
  const slugs: string[] = [];
  return nomes.map((name, i) => {
    const slug = slugDeNome(name, slugs);
    slugs.push(slug);
    return {
      id: chaveDoPasso(org, "etapa", [funil, slug]),
      name,
      slug,
      is_won: i === abertas.length,
      is_lost: i === abertas.length + 1,
    };
  });
}
export async function prepararImplantacao(
  c: ContextoPlano,
  pedido: z.infer<typeof pedidoDeImplantacao>,
) {
  const passos: PassoEmpresa[] = [];
  function usar(tipo: Recurso["recurso"], nome: string) {
    const item = passos.find(
      (p) => chave(p.conteudo.recurso, p.conteudo.nome) === chave(tipo, nome),
    );
    if (!item) throw new Impedimento("Confira os nomes dos recursos que deseja vincular.");
    return item;
  }
  for (const r of ordenarRecursos(pedidoDeImplantacao.parse(pedido).recursos)) {
    const existente = await localizar(c, r);
    const id =
      existente ??
      chaveDoPasso(c.org, "rascunho:" + r.recurso, r.nome.normalize("NFKC").trim().toLowerCase());
    const p: PassoEmpresa = {
      tipo: "implantacao",
      id,
      conteudo: r,
      modo: existente ? "usar" : "criar",
      anterior: null,
      destino: null,
      materiais: [],
      fluxo_id: null,
      etapas: [],
    };
    if (r.recurso === "funil" && !existente) {
      if (!r.etapas_abertas)
        throw new Impedimento("Qual funil devo usar? Para criar um, informe as etapas abertas.");
      p.etapas = etapasNovas(c.org, id, r.etapas_abertas);
    }
    if (r.recurso === "material" && !existente && !r.itens)
      throw new Impedimento("Escolha um material existente ou informe as perguntas e respostas.");
    if (r.recurso === "fluxo") {
      if (!existente && !r.etapas)
        throw new Impedimento("Escolha um acompanhamento existente ou informe as esperas e ações.");
      if (r.etapas) desenharFluxo(r);
    }
    const recorte =
      r.recurso === "agente" && r.funil
        ? { funil: r.funil, etapa: null }
        : r.recurso === "automacao"
          ? r.recorte
          : null;
    if (recorte) {
      const funil = usar("funil", recorte.funil);
      const etapa = recorte.etapa
        ? funil.etapas.filter((e) => chaveDeNome(e.name) === chaveDeNome(recorte.etapa!))
        : [];
      if (recorte.etapa && etapa.length !== 1)
        throw new Impedimento("Qual é o nome exato da etapa nesse funil?");
      p.destino = {
        funil: { id: funil.id, nome: funil.conteudo.nome },
        etapa: etapa[0] ? { id: etapa[0].id, nome: etapa[0].name } : null,
      };
    }
    if (r.recurso === "agente") {
      if (!existente && !r.instrucoes)
        throw new Impedimento("Qual é a função do novo agente e como ele deve atender?");
      if (r.ferramentas?.length) await validarFerramentasDoRascunho(c.org, r.ferramentas);
      if (r.fluxo) p.fluxo_id = usar("fluxo", r.fluxo).id;
      p.materiais = r.materiais.map((nome) => usar("material", nome).id);
      if (new Set(p.materiais).size !== p.materiais.length)
        throw new Impedimento("Há passos repetidos. Revise o pedido.");
    }
    if (r.recurso === "automacao") {
      if (r.efeito.acao === "iniciar") p.fluxo_id = usar("fluxo", r.efeito.fluxo).id;
      const regra = montarRegra(r, p.fluxo_id, p.destino);
      p.exclusoes_simuladas = ensaiarFiltros(r, p.destino, regra.conditions);
    }
    if (existente) {
      const atual = await estadoDoRecurso(c, p);
      p.anterior = atual.estado;
      if (atual.vincular) p.modo = "vincular";
      if (atual.etapas) p.etapas = atual.etapas;
    }
    passos.push(p);
  }
  const plano = assinarPlano({
    org: c.org,
    usuario: c.usuario,
    id: randomUUID(),
    fuso: "UTC",
    publico: null,
    conferidos: [],
    passos,
    vence: new Date(Date.now() + 900000).toISOString(),
    dependencias: await dependencias(c),
  });
  // Reservar espaço para todos os recibos antes de aceitar o primeiro efeito.
  const bytes = Buffer.byteLength(JSON.stringify({ acao: "confirmar", plano }));
  if (bytes + passos.length * 200 > 59600)
    throw new Impedimento("Reduza o tamanho do plano ou divida a implantação.");
  return plano;
}
