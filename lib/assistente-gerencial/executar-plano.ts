import { relerEmJanelas } from "./janelas-do-plano";
import "server-only";
import { NextRequest } from "next/server";
import { z } from "zod";
import { POST as criarTarefa } from "@/app/api/v1/tasks/route";
import { POST as criarNegocio } from "@/app/api/v1/leads/route";
import { PATCH as editarRegra } from "@/app/api/v1/automation-rules/[id]/route";
import { hashDoCorpo } from "@/lib/api/idempotency";
import {
  acesso,
  conferirRegra,
  Impedimento,
  mudou,
  negocio,
  selecionar,
  type ContextoPlano,
} from "./preparar-plano";
import { chaveDeCriacao, corpoDaTarefa } from "./chaves-de-criacao";
import { assinarPlano } from "./assinatura-do-plano";
import type { DadosDoPlano, Passo, ReciboDoPasso } from "./plano";
import { assistenteHabilitado } from "./habilitado";

export const incerto =
  "Este passo pode ter sido gravado. Confira os registros antes de fazer outro pedido.";
function exigir(condicao: unknown, erro = mudou): asserts condicao {
  if (!condicao) throw new Impedimento(erro);
}
// Sem recibo conclusivo, a janela só pode consultar. Conflitos encerram a revisão.
function exigirResultado(condicao: unknown) {
  if (!condicao) throw new Error(incerto);
}
function mesmo(a: unknown, b: unknown) {
  exigir(hashDoCorpo(a) === hashDoCorpo(b));
}
function vinculo(p: Extract<Passo, { tipo: "tarefa" }>, d: DadosDoPlano) {
  if (p.reposicao) return p.reposicao.negocio;
  if (p.negocio === null) return null;
  const alvo = d.passos[p.negocio],
    recibo = d.conferidos[p.negocio];
  exigir(alvo?.tipo === "negocio" && alvo.contato.id === p.contato.id && recibo);
  return recibo.id;
}
async function verificar(
  c: ContextoPlano,
  d: DadosDoPlano,
  p: Passo,
  id: string,
): Promise<ReciboDoPasso> {
  if (p.tipo === "catalogo") throw new Impedimento(mudou);
  if (p.tipo === "corrigir_vendedor") {
    const { conferirVendedor } = await import("./correcao-da-tarefa");
    return conferirVendedor(c, p);
  }
  if (p.tipo === "modelos_de_tarefas") {
    const { conferirModelos } = await import("./empresa/modelos");
    return conferirModelos(c, p);
  }
  if (p.tipo === "operacao_empresa") {
    const { conferirOperacao } = await import("./empresa/operacoes");
    return conferirOperacao(c, p, id);
  }
  if (p.tipo === "etiqueta") {
    const { conferirEtiqueta } = await import("./empresa/etiquetas");
    return conferirEtiqueta(c, p);
  }
  if (p.tipo === "aplicar_modelo") {
    const { conferirAplicacao } = await import("./empresa/aplicar-modelo");
    return conferirAplicacao(c, p);
  }
  if (p.tipo === "ajuste") {
    const { conferirAjuste } = await import("./empresa/ajustes");
    return conferirAjuste(c, p);
  }
  if (p.tipo === "implantacao") {
    const { conferirRecurso } = await import("./reler-implantacao");
    return conferirRecurso(c, p);
  }
  if (p.tipo === "regra") {
    const { atual, passo } = await conferirRegra(c, false, { id });
    exigir(atual === p.ativa);
    mesmo({ ...passo, ativa: atual, versao: p.versao }, p);
    return { id, versao: passo.versao };
  }
  if (p.tipo === "negocio") {
    await acesso(c, "pipelines");
    await acesso(c, "crm_leads");
    const { data } = await c.db
      .from("crm_leads")
      .select("updated_at,title,status,owner_user_id")
      .eq("id", id)
      .eq("organization_id", c.org)
      .eq("contact_id", p.contato.id)
      .eq("pipeline_id", p.funil.id)
      .eq("stage_id", p.etapa.id)
      .maybeSingle()
      .throwOnError();
    exigir(data && data.title === p.titulo && data.status === "open");
    exigir(
      p.existente
        ? id === p.existente.id && data.updated_at === p.existente.versao
        : data.owner_user_id === c.usuario,
    );
    return { id, versao: data.updated_at };
  }
  if (p.tipo !== "tarefa") {
    const { conferirDaEquipe } = await import("./operacao-entre-areas");
    return conferirDaEquipe(c, p, id);
  }
  if (p.reposicao) {
    await acesso(c, "contacts");
    await acesso(c, "crm_leads");
  }
  await acesso(c, "crm_tasks");
  const { data } = await c.db
    .from("crm_tasks")
    .select("updated_at,lead_id,title,due_date,status")
    .eq("id", id)
    .eq("organization_id", c.org)
    .eq("contact_id", p.contato.id)
    .eq("assigned_to", p.responsavel?.id ?? c.usuario)
    .eq("created_by", c.usuario)
    .maybeSingle()
    .throwOnError();
  exigir(
    data &&
      data.title === p.titulo &&
      data.status === "pending" &&
      data.lead_id === vinculo(p, d) &&
      data.due_date &&
      Date.parse(data.due_date) === Date.parse(p.prazo),
  );
  return { id, versao: data.updated_at };
}

async function antesDoEfeito(c: ContextoPlano, d: DadosDoPlano) {
  exigir(await assistenteHabilitado(c.org), "O assistente está desligado nesta empresa.");
  exigir(Date.parse(d.vence) > Date.now());
}
const entidade = z.object({ id: z.uuid() });
const resultadoTarefa = z.object({ task: entidade });
const resultadoNegocio = z.object({ lead: entidade });

async function executar(
  c: ContextoPlano,
  d: DadosDoPlano,
  p: Passo,
  confirmado: boolean,
  origem: string,
) {
  if (p.tipo === "catalogo") throw new Impedimento(mudou);
  if (p.tipo === "corrigir_vendedor") {
    if (confirmado) {
      const { atribuirVendedor } = await import("./correcao-da-tarefa");
      await atribuirVendedor(c, p, () => antesDoEfeito(c, d));
    }
    return p.prova.negocio;
  }
  if (p.tipo === "modelos_de_tarefas") {
    if (confirmado) {
      const { salvarModelos } = await import("./empresa/modelos");
      await salvarModelos(c, p, () => antesDoEfeito(c, d));
    }
    return p.id;
  }
  if (p.tipo === "operacao_empresa") {
    if (!confirmado) throw new Impedimento(mudou);
    const { gravarOperacao } = await import("./empresa/operacoes");
    return gravarOperacao(c, p, () => antesDoEfeito(c, d));
  }
  if (p.tipo === "etiqueta") {
    if (confirmado) {
      const { criarEtiqueta } = await import("./empresa/etiquetas");
      await criarEtiqueta(c, p, () => antesDoEfeito(c, d));
    }
    return p.id;
  }
  if (p.tipo === "aplicar_modelo") {
    if (confirmado) {
      const { aplicar } = await import("./empresa/aplicar-modelo");
      await aplicar(c, p, () => antesDoEfeito(c, d));
    }
    return p.id;
  }
  if (p.tipo === "ajuste") {
    if (confirmado) {
      const { aplicarAjuste } = await import("./empresa/ajustes");
      await aplicarAjuste(c, p, () => antesDoEfeito(c, d));
    }
    return p.id;
  }
  if (p.tipo === "implantacao") {
    if (confirmado) {
      const { salvarRecurso } = await import("./salvar-implantacao");
      await salvarRecurso(c, p, origem, () => antesDoEfeito(c, d));
    }
    return p.id;
  }
  if (p.tipo === "regra") {
    const { atual, passo } = await conferirRegra(c, p.ativa, { id: p.id });
    if (!confirmado) {
      exigirResultado(atual === p.ativa);
      return p.id;
    }
    mesmo(passo, p);
    exigir(atual !== p.ativa);
    await antesDoEfeito(c, d);
    const req = new NextRequest(new URL("/api/v1/automation-rules/" + p.id, origem), {
      method: "PATCH",
      body: JSON.stringify({ is_active: p.ativa }),
    });
    const resposta = await editarRegra(req, {
      params: Promise.resolve({ id: p.id }),
      revisao: {
        empresa: c.org,
        usuario: c.usuario,
        versao: p.versao,
        ativa: atual,
      },
    });
    exigir(resposta.status !== 409);
    exigirResultado(resposta.ok);
    return p.id;
  }
  if (p.tipo !== "negocio" && p.tipo !== "tarefa") {
    const { executarDaEquipe } = await import("./operacao-entre-areas");
    return executarDaEquipe(c, p, confirmado, origem, () => antesDoEfeito(c, d));
  }
  if (p.tipo === "tarefa" && p.responsavel) {
    const { resolverResponsavel } = await import("./operacao-entre-areas");
    mesmo(await resolverResponsavel(c, p.responsavel.nome), p.responsavel);
  }
  const criar = p.tipo === "negocio";
  await acesso(c, criar ? "crm_leads" : "crm_tasks");
  const endpoint = criar ? "/api/v1/leads" : "/api/v1/tasks";
  const lead = criar ? null : vinculo(p, d);
  const corpo = criar
    ? {
        title: p.titulo,
        contact_id: p.contato.id,
        pipeline_id: p.funil.id,
        stage_id: p.etapa.id,
        owner_user_id: c.usuario,
      }
    : corpoDaTarefa(c.usuario, p, lead);
  const chave = chaveDeCriacao(c, p, lead, d.geracoes?.[d.conferidos.length]);
  if (!criar || !p.existente) {
    const { data } = await c.db
      .from("idempotency_keys")
      .select("status_code,response_body")
      .eq("organization_id", c.org)
      .eq("endpoint", endpoint)
      .eq("key", chave)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle()
      .throwOnError();
    if (data) {
      exigirResultado(data.status_code === 201);
      // Recibo não autoriza nada. O ID volta à leitura com RLS e comparação de campos.
      return criar
        ? resultadoNegocio.parse(data.response_body).lead.id
        : resultadoTarefa.parse(data.response_body).task.id;
    }
  }
  if (criar) {
    mesmo(
      p,
      await negocio(c, p.contato, {
        tipo: "negocio",
        funil: p.funil.nome,
        etapa: p.etapa.nome,
        titulo: p.titulo,
      }),
    );
    if (p.existente) return p.existente.id;
  } else {
    if (p.reposicao && confirmado) {
      const { revalidarCorrecao } = await import("./correcao-da-tarefa");
      await revalidarCorrecao(c, p);
    }
    exigir(Date.parse(p.prazo) > Date.now());
    const q = c.db
      .from("crm_tasks")
      .select("id")
      .eq("organization_id", c.org)
      .eq("assigned_to", p.responsavel?.id ?? c.usuario)
      .eq("contact_id", p.contato.id)
      .eq("title", p.titulo)
      .eq("due_date", p.prazo);
    const { data } = await (lead ? q.eq("lead_id", lead) : q.is("lead_id", null))
      .limit(1)
      .throwOnError();
    exigir(!data.length, "Já existe uma tarefa com esse título e prazo. Confira em Tarefas.");
  }
  exigirResultado(confirmado);
  await antesDoEfeito(c, d);
  const req = new NextRequest(new URL(endpoint, origem), {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": chave },
    body: JSON.stringify(corpo),
  });
  const resposta = await (criar ? criarNegocio(req) : criarTarefa(req));
  exigirResultado(resposta.status < 500);
  exigir(resposta.ok, "O CRM recusou este passo. Revise os campos e as permissões pela tela.");
  const { data } = await resposta.json();
  return criar ? entidade.parse(data).id : resultadoTarefa.parse(data).task.id;
}

async function conferirProgresso(c: ContextoPlano, d: DadosDoPlano) {
  if (d.publico) {
    const contatos = new Map(
      d.passos.flatMap((p) => (!("contato" in p) ? [] : [[p.contato.id, p.contato] as const])),
    );
    mesmo(await selecionar(c, d.publico, d.fuso), [...contatos.values()]);
  }
  if (d.passos.every((p) => p.tipo === "implantacao")) {
    await relerEmJanelas(d.conferidos, async (anterior, i) => {
      mesmo(await verificar(c, d, d.passos[i]!, anterior.id), anterior);
    });
    return;
  }
  const indice = d.conferidos.length;
  for (let i = 0; i < indice; i++) {
    const anterior = d.conferidos[i]!;
    mesmo(await verificar(c, d, d.passos[i]!, anterior.id), anterior);
  }
}

/** Nenhuma releitura permite executar um passo. O próximo clique passa por avancar. */
export async function revisarPendentes(
  c: ContextoPlano,
  d: DadosDoPlano,
  incerto: boolean,
  renovar = false,
) {
  if (d.studio) {
    const { conferirMapa } = await import("./studio/conferir-mapa");
    await conferirMapa(c.org, d.studio);
  }
  if (d.catalogo) {
    const { revisarCatalogo } = await import("./catalogo/integrar");
    return revisarCatalogo(c, d, incerto, renovar);
  }
  const passos = [...d.passos];
  await conferirProgresso(c, d);
  if (passos.every((p) => p.tipo === "implantacao")) {
    const { revisarRecurso } = await import("./reler-implantacao");
    await relerEmJanelas(passos.slice(d.conferidos.length), (p, i) =>
      revisarRecurso(c, p, incerto && i === 0),
    );
    return passos;
  }
  for (const [i, p] of d.passos.slice(d.conferidos.length).entries()) {
    if (p.tipo === "catalogo") throw new Impedimento(mudou);
    const indice = d.conferidos.length + i;
    if (p.tipo === "modelos_de_tarefas") {
      const { revisarModelos } = await import("./empresa/modelos");
      await revisarModelos(c, p, incerto && i === 0);
      continue;
    }
    if (p.tipo === "operacao_empresa") {
      const { revisarOperacao } = await import("./empresa/operacoes");
      await revisarOperacao(c, p);
      continue;
    }
    if (p.tipo === "etiqueta") {
      const { revisarEtiqueta } = await import("./empresa/etiquetas");
      await revisarEtiqueta(c, p, incerto && i === 0);
      continue;
    }
    if (p.tipo === "aplicar_modelo") {
      const { revisarAplicacao } = await import("./empresa/aplicar-modelo");
      await revisarAplicacao(c, p, incerto && i === 0);
      continue;
    }
    if (p.tipo === "ajuste") {
      const { revisarAjuste } = await import("./empresa/ajustes");
      await revisarAjuste(c, p, incerto && i === 0);
      continue;
    }
    if (p.tipo === "implantacao") {
      const { revisarRecurso } = await import("./reler-implantacao");
      await revisarRecurso(c, p, incerto && i === 0);
      continue;
    }
    if (d.jornada && d.passos.length === 1 && !renovar && !incerto) {
      if (p.tipo === "corrigir_vendedor" || (p.tipo === "tarefa" && p.reposicao)) {
        const { revalidarCorrecao } = await import("./correcao-da-tarefa");
        await revalidarCorrecao(c, p);
        continue;
      }
      if (p.tipo === "regra") {
        const { atual, passo } = await conferirRegra(c, p.ativa, { id: p.id });
        mesmo(passo, p);
        exigir(atual !== p.ativa);
        continue;
      }
    }
    if (p.tipo === "corrigir_vendedor" || (p.tipo === "tarefa" && p.reposicao))
      throw new Impedimento(mudou); // Correções são individuais e não se renovam.
    if (p.tipo === "negocio") {
      await acesso(c, "crm_leads");
      await acesso(c, "pipelines");
      if (incerto && i === 0) continue;
      const atual = await negocio(c, p.contato, {
        tipo: "negocio",
        funil: p.funil.nome,
        etapa: p.etapa.nome,
        titulo: p.titulo,
      });
      exigir(
        atual.funil.id === p.funil.id &&
          atual.etapa.id === p.etapa.id &&
          (!p.existente || atual.existente?.id === p.existente.id),
      );
      if (!renovar) mesmo(p, atual);
      passos[indice] = atual;
    } else if (p.tipo === "tarefa") {
      await acesso(c, "crm_tasks");
      if (p.responsavel) {
        const { resolverResponsavel } = await import("./operacao-entre-areas");
        mesmo(await resolverResponsavel(c, p.responsavel.nome), p.responsavel);
      }
      exigir((incerto && i === 0) || Date.parse(p.prazo) > Date.now());
    } else if (p.tipo !== "regra") {
      const { revisarDaEquipe } = await import("./operacao-entre-areas");
      await revisarDaEquipe(c, p, incerto && i === 0);
    } else throw new Impedimento(mudou);
  }
  return passos;
}

/** A assinatura vincula a revisão, a ordem, os IDs e as versões já conferidas.
 * Não recebe o índice nem os IDs dos efeitos do modelo. */
export async function avancar(
  c: ContextoPlano,
  d: DadosDoPlano,
  confirmado: boolean,
  origem: string,
) {
  if (d.studio) {
    const { conferirMapa } = await import("./studio/conferir-mapa");
    await conferirMapa(c.org, d.studio);
  }
  if (d.catalogo) {
    const { executarCatalogo } = await import("./catalogo/integrar");
    return executarCatalogo(c, d, confirmado, origem);
  }
  let podeTerGravado = !confirmado;
  try {
    await conferirProgresso(c, d);
    const indice = d.conferidos.length;
    const p = d.passos[indice];
    exigir(p);
    const id = await executar(c, d, p, confirmado, origem);
    podeTerGravado ||= p.tipo !== "negocio" || !p.existente;
    const recibo = await verificar(c, d, p, id);
    return assinarPlano({ ...d, conferidos: [...d.conferidos, recibo] });
  } catch (e) {
    if (podeTerGravado && e instanceof Impedimento) {
      throw new Impedimento(
        e.message === mudou
          ? "Os dados mudaram. Este passo pode ter sido gravado. Confira os registros antes de fazer outro pedido."
          : incerto,
      );
    }
    throw e;
  }
}
