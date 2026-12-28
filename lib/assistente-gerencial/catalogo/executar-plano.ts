import { conferirMeta, gravarMeta, revisarMeta } from "./meta-mensal";
import { conferirPublicacao, publicarRevisado } from "./publicacao-do-fluxo";
import { aplicarVinculo, conferirVinculo } from "./conferencia-da-rotina";
import { conferirEtiqueta, editarEtiqueta } from "./etiqueta-da-regra";
import { conferirRetomada, executarRetomada } from "./retomada";
import { conferirAgente, executarAgente } from "./rascunho-do-agente";
import { conferirEspera, gravarEspera, lerFluxo } from "./espera-do-fluxo";
import { criarRascunho, revalidarRascunho, verificarRascunho } from "./rotinas";
import { PATCH as editarRegra } from "@/app/api/v1/automation-rules/[id]/route";
import { conferirRegra } from "./preparar-plano";
import "server-only";
import {
  revisarAtendimento as reverConfiguracao,
  gravarAtendimento,
  conferirAtendimento as conferirAjusteDeAtendimento,
} from "./atendimento-revisado";
import { revisarOperacao, gravarOperacao, conferirOperacao } from "./operacao-revisada";
import { revisarDestino } from "./destino-da-tarefa";
import { conferirConsulta, gravarConsulta, revisarConsulta } from "./reserva-clinica";
import {
  conferirSetor as conferirSetorDaEquipe,
  gravarSetor as gravarSetorDaEquipe,
  revisarSetor as revisarSetorDaEquipe,
} from "./setor-da-equipe";
import {
  conferirConfiguracao,
  revisarConfiguracao,
  salvarConfiguracao,
} from "./configuracao-de-ia";
import {
  conferirResponsavel,
  gravarResponsavel,
  revisarResponsavel,
} from "./responsavel-da-agenda";
import {
  gravarCampo,
  revisarCampo,
  conferirCampo,
  type ArquivosDaRevisao,
} from "./documento-do-operador";
import {
  gravarDiagnostico,
  revisarDiagnostico,
  conferirDiagnostico,
} from "./diagnostico-comercial";
import { editarTarefa, revisarEdicao, conferirEdicao } from "./editar-tarefa";
import {
  atribuirResponsavel,
  conferirResponsavelDoNegocio,
  revisarResponsavelDoNegocio,
} from "./responsavel-do-negocio";
import { conferirDesfecho, gravarDesfecho, revisarDesfecho } from "./desfecho-do-operador";
import { conferirAgenda, gravarAgenda, revisarAgenda } from "./agenda-do-operador";
import { conferirSelecao, gravarSelecao, revisarSelecao } from "./selecao-da-prospeccao";
import {
  conferirAcaoCampanha,
  revisarAcaoCampanha,
  executarAcaoCampanha,
} from "./acao-de-campanha";
import { conferirCadastro, gravarCadastro, revisarCadastro } from "./cadastro-comercial";
import {
  conferirAtendimento,
  executarAtendimento,
  revisarAtendimento,
} from "./repasse-do-operador";
import { conferirSetor, executarSetor, revisarSetor } from "./setor-do-operador";
import { conferirEtapa, gravarEtapa, revisarEtapa } from "./etapa-do-funil";
import { conferirVersao, gravarVersao, revisarVersao } from "./versao-do-agente";
import { conferirTratamento, gravarTratamento } from "./tratamento-do-contato";
import { NextRequest } from "next/server";
import { z } from "zod";
import { POST as moverNegocio } from "@/app/api/v1/leads/[id]/move/route";
import { POST as criarTarefa } from "@/app/api/v1/tasks/route";
import { POST as criarNegocio } from "@/app/api/v1/leads/route";
import { hashDoCorpo } from "@/lib/api/idempotency";
import {
  acesso,
  Impedimento,
  mudou,
  negocio,
  selecionar,
  type ContextoPlano,
} from "./preparar-plano";
import { chaveDoPasso } from "../assinatura-do-plano";
import { montarRevisao } from "./plano";
import type { DadosDoPlano, Passo, ReciboDoPasso } from "./plano";
import { assistenteHabilitado } from "../habilitado";

export const incerto = "Não consegui confirmar o resultado. Confira os registros antes de repetir.";
function exigir(condicao: unknown, erro = mudou): asserts condicao {
  if (!condicao) throw new Impedimento(erro);
}
function mesmo(a: unknown, b: unknown) {
  exigir(hashDoCorpo(a) === hashDoCorpo(b));
}
function vinculo(p: Extract<Passo, { tipo: "tarefa" }>, d: DadosDoPlano) {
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
  atividadeNoNegocio = false,
): Promise<ReciboDoPasso> {
  if (p.tipo === "publicacao") return conferirPublicacao(c, p);
  if (p.tipo === "vinculo_da_regra") {
    exigir(id === p.id);
    return conferirVinculo(c, p);
  }
  if (p.tipo === "etiqueta_da_regra") {
    exigir(id === p.id);
    return conferirEtiqueta(c, p);
  }
  if (p.tipo === "retomada") {
    exigir(p.id === id);
    return conferirRetomada(c, p);
  }
  if (p.tipo === "agente") {
    const recibo = await conferirAgente(c, p);
    exigir(recibo.id === id);
    return recibo;
  }
  if (p.tipo === "usar_fluxo") {
    const f = await lerFluxo(c, { id });
    exigir(f.id === p.id && f.nome === p.nome && f.versao === p.versao);
    return { id: f.id, versao: f.versao };
  }
  if (p.tipo === "espera") {
    exigir(p.id === id);
    return conferirEspera(c, p);
  }
  if (p.tipo === "rascunho") {
    exigir(p.id === id);
    return verificarRascunho(c, p);
  }
  if (p.tipo === "regra") {
    const { atual, passo } = await conferirRegra(c, false, { id });
    exigir(atual === p.ativa);
    // O recibo verifica o estado salvo. A contagem da fila só faz parte da autorização.
    const { pendentes: _filaNaRevisao, ...revisado } = p;
    mesmo({ ...passo, ativa: atual, versao: p.versao }, revisado);
    return { id, versao: passo.versao };
  }
  if (p.tipo === "ficha") {
    exigir(id === p.id);
    const { conferirFicha } = await import("./fichas-do-plano");
    return conferirFicha(c, p);
  }
  if (p.tipo === "configuracao_ia") {
    exigir(id === p.id);
    return conferirConfiguracao(c, p);
  }
  if (p.tipo === "operacao_ia") {
    const { conferirOperacao } = await import("./efeito-da-operacao");
    const recibo = await conferirOperacao(c, p);
    exigir(id === p.operacao || id === recibo.id);
    return recibo;
  }
  if (p.tipo === "apoio_inbox") {
    const { conferirApoio } = await import("./apoio-da-inbox");
    const recibo = await conferirApoio(c, p);
    exigir(id === p.operacao || id === recibo.id);
    return recibo;
  }
  if (p.tipo === "registro_comercial") {
    exigir(id === p.operacao);
    const { conferirRegistro } = await import("./escrita-do-registro");
    const recibo = await conferirRegistro(c, p);
    return { id, versao: recibo.versao };
  }
  if (p.tipo === "alteracao_amigo") {
    exigir(id === p.operacao);
    const { conferirAmigo } = await import("./alteracao-amigo");
    return conferirAmigo(c, p);
  }
  if (p.tipo === "reserva_clinica") {
    exigir(id === p.operacao);
    return conferirConsulta(c, p);
  }
  if (p.tipo === "meta_mensal") return conferirMeta(c, p, id);
  if (p.tipo === "editar_setor") {
    exigir(id === p.id);
    return conferirSetorDaEquipe(c, p);
  }
  if (p.tipo === "responsavel_do_tipo") {
    exigir(id === p.id);
    return conferirResponsavel(c, p);
  }
  if (p.tipo === "compromisso") {
    exigir(id === p.id);
    return conferirAgenda(c, p);
  }
  if (p.tipo === "etapa_do_funil" || p.tipo === "versao_do_agente") {
    const r = p.tipo === "etapa_do_funil" ? await conferirEtapa(c, p) : await conferirVersao(c, p);
    exigir(id === p.operacao || id === r.id);
    return r;
  }
  if (p.tipo === "configurar_atendimento") {
    exigir(id === p.id);
    return conferirAjusteDeAtendimento(c, p);
  }
  if (p.tipo === "operacao_revisada") {
    exigir(id === p.id);
    return conferirOperacao(c, p);
  }
  if (p.tipo === "responsavel_do_negocio") {
    exigir(id === p.id);
    return conferirResponsavelDoNegocio(c, p);
  }
  if (p.tipo === "sugerir_campo" || p.tipo === "diagnostico_comercial") {
    exigir(id === p.id);
    return p.tipo === "sugerir_campo" ? conferirCampo(c, p) : conferirDiagnostico(c, p);
  }
  if (p.tipo === "editar_tarefa") {
    exigir(id === p.id);
    return conferirEdicao(c, p);
  }
  if (p.tipo === "desfecho") {
    exigir(id === (p.efeito.acao === "encerrar_caso" ? p.efeito.caso : p.id));
    return conferirDesfecho(c, p);
  }
  if (p.tipo === "selecao_prospeccao") {
    exigir(id === p.id);
    return conferirSelecao(c, p);
  }
  if (p.tipo === "acao_campanha") {
    exigir(id === p.id);
    return conferirAcaoCampanha(c, p);
  }
  if (p.tipo === "cadastro_comercial") {
    exigir(id === p.id);
    return conferirCadastro(c, p);
  }
  if (p.tipo === "tratamento") {
    exigir(id === p.contato.id);
    return conferirTratamento(c, p, true);
  }
  if (p.tipo === "repasse" || p.tipo === "nota_interna") {
    exigir(id === p.operacao);
    return conferirAtendimento(c, p);
  }
  if (p.tipo === "setor_da_conversa") {
    exigir(id === p.operacao);
    return conferirSetor(c, p);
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
    if (p.responsavel !== undefined)
      exigir((data.owner_user_id ?? null) === (p.responsavel?.id ?? null));
    exigir(
      p.existente
        ? id === p.existente.id &&
            (atividadeNoNegocio || p.origem !== undefined || data.updated_at === p.existente.versao)
        : data.owner_user_id === c.usuario,
    );
    return { id, versao: data.updated_at };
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

function relerNegocio(c: ContextoPlano, p: Extract<Passo, { tipo: "negocio" }>) {
  return negocio(
    c,
    p.contato,
    p.origem
      ? { tipo: "mover_negocio", funil: p.funil.nome, etapa: p.etapa.nome }
      : { tipo: "negocio", funil: p.funil.nome, etapa: p.etapa.nome, titulo: p.titulo },
  );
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
  if (p.tipo === "vinculo_da_regra") {
    if (confirmado) await aplicarVinculo(c, p, origem, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "etiqueta_da_regra") {
    if (confirmado) await editarEtiqueta(c, p, origem, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "retomada") {
    if (confirmado) await executarRetomada(c, p, origem, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "agente") {
    if (confirmado) await executarAgente(c, p, () => antesDoEfeito(c, d));
    return p.operacao.tipo === "teste" ? p.resultado : p.rascunho;
  }
  if (p.tipo === "usar_fluxo") return p.id;
  if (p.tipo === "espera") {
    if (confirmado) await gravarEspera(c, p, origem, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "rascunho") {
    if (p.fluxo_id) exigir(d.conferidos.some((r) => r.id === p.fluxo_id));
    if (confirmado) await criarRascunho(c, p, origem, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "regra") {
    const { atual, passo } = await conferirRegra(c, confirmado && p.ativa, { id: p.id });
    if (!confirmado) {
      exigir(atual === p.ativa, incerto);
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
    exigir(resposta.ok, resposta.status === 409 ? mudou : incerto);
    return p.id;
  }
  if (p.tipo === "publicacao") throw new Impedimento(mudou);
  if (p.tipo === "ficha") {
    if (confirmado) {
      const { executarFicha } = await import("./fichas-do-plano");
      await executarFicha(c, p, () => antesDoEfeito(c, d));
    }
    return p.id;
  }
  if (p.tipo === "configuracao_ia") {
    if (confirmado) await salvarConfiguracao(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "operacao_ia") {
    const { gravarOperacao } = await import("./efeito-da-operacao");
    if (confirmado) await gravarOperacao(c, p, () => antesDoEfeito(c, d));
    return p.operacao;
  }
  if (p.tipo === "apoio_inbox") {
    const { gravarApoio } = await import("./apoio-da-inbox");
    if (confirmado) await gravarApoio(c, p, () => antesDoEfeito(c, d));
    return p.operacao;
  }
  if (p.tipo === "registro_comercial") {
    const { gravarRegistro } = await import("./escrita-do-registro");
    if (confirmado) await gravarRegistro(c, p, () => antesDoEfeito(c, d));
    return p.operacao;
  }
  if (p.tipo === "alteracao_amigo") {
    const { gravarAmigo } = await import("./alteracao-amigo");
    if (confirmado) await gravarAmigo(c, p, () => antesDoEfeito(c, d));
    return p.operacao;
  }
  if (p.tipo === "reserva_clinica") {
    if (confirmado) await gravarConsulta(c, p, () => antesDoEfeito(c, d));
    return p.operacao;
  }
  if (p.tipo === "meta_mensal") {
    if (confirmado) await gravarMeta(c, p, () => antesDoEfeito(c, d));
    return (await conferirMeta(c, p)).id;
  }
  if (p.tipo === "editar_setor") {
    if (confirmado) await gravarSetorDaEquipe(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "responsavel_do_tipo") {
    if (confirmado) await gravarResponsavel(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "etapa_do_funil" || p.tipo === "versao_do_agente") {
    if (confirmado) {
      const antes = () => antesDoEfeito(c, d);
      if (p.tipo === "etapa_do_funil") await gravarEtapa(c, p, antes);
      else await gravarVersao(c, p, antes);
    }
    return p.operacao;
  }
  if (p.tipo === "configurar_atendimento") {
    if (confirmado) await gravarAtendimento(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "operacao_revisada") {
    if (confirmado) await gravarOperacao(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "responsavel_do_negocio") {
    if (confirmado) await atribuirResponsavel(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "sugerir_campo") {
    if (confirmado) await gravarCampo(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "diagnostico_comercial") {
    if (confirmado) await gravarDiagnostico(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "editar_tarefa") {
    if (confirmado) await editarTarefa(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "desfecho") {
    if (confirmado) await gravarDesfecho(c, p, () => antesDoEfeito(c, d));
    return p.efeito.acao === "encerrar_caso" ? p.efeito.caso : p.id;
  }
  if (p.tipo === "compromisso") {
    if (confirmado) await gravarAgenda(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "selecao_prospeccao") {
    if (confirmado) await gravarSelecao(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "acao_campanha") {
    if (confirmado) await executarAcaoCampanha(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "cadastro_comercial") {
    if (confirmado) await gravarCadastro(c, p, () => antesDoEfeito(c, d));
    return p.id;
  }
  if (p.tipo === "tratamento") {
    if (confirmado) await gravarTratamento(c, p, origem, () => antesDoEfeito(c, d));
    return p.contato.id;
  }
  if (p.tipo === "repasse" || p.tipo === "nota_interna") {
    if (confirmado) await executarAtendimento(c, p, origem, () => antesDoEfeito(c, d));
    return p.operacao;
  }
  if (p.tipo === "setor_da_conversa") {
    if (confirmado) await executarSetor(c, p, () => antesDoEfeito(c, d));
    return p.operacao;
  }
  if (p.tipo === "negocio" && p.origem) {
    exigir(p.existente);
    if (confirmado) {
      mesmo(p, await relerNegocio(c, p));
      await antesDoEfeito(c, d);
      const req = new NextRequest(new URL("/api/v1/leads/" + p.existente.id + "/move", origem), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage_id: p.etapa.id, expected_updated_at: p.existente.versao }),
      });
      const resultado = await moverNegocio(req, {
        params: Promise.resolve({ id: p.existente.id }),
      });
      if (!resultado.ok) {
        if (resultado.status === 422) {
          const recusa = z
            .object({ error: z.object({ message: z.string() }) })
            .safeParse(await resultado.json());
          if (recusa.success) throw new Impedimento(recusa.data.error.message);
        }
        throw new Impedimento(resultado.status === 409 ? mudou : incerto);
      }
    }
    return p.existente.id;
  }
  const criar = p.tipo === "negocio";
  await acesso(c, criar ? "crm_leads" : "crm_tasks");
  const endpoint = criar ? "/api/v1/leads" : "/api/v1/tasks";
  const corpo = criar
    ? {
        title: p.titulo,
        contact_id: p.contato.id,
        pipeline_id: p.funil.id,
        stage_id: p.etapa.id,
        owner_user_id: c.usuario,
      }
    : {
        title: p.titulo,
        assigned_to: p.responsavel?.id ?? c.usuario,
        due_date: p.prazo,
        contact_id: p.contato.id,
        lead_id: vinculo(p, d),
      };
  const chave = chaveDoPasso(c.org, p.tipo, criar ? [p.contato.id, p.funil.id] : corpo);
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
      exigir(data.status_code === 201, incerto);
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
    exigir(Date.parse(p.prazo) > Date.now());
    const q = c.db
      .from("crm_tasks")
      .select("id")
      .eq("organization_id", c.org)
      .eq("assigned_to", p.responsavel?.id ?? c.usuario)
      .eq("contact_id", p.contato.id)
      .eq("title", p.titulo)
      .eq("due_date", p.prazo);
    const lead = vinculo(p, d);
    const { data } = await (lead ? q.eq("lead_id", lead) : q.is("lead_id", null))
      .limit(1)
      .throwOnError();
    exigir(!data.length, "Já existe uma tarefa com esse título e prazo. Confira em Tarefas.");
  }
  exigir(confirmado, incerto);
  if (!criar) await revisarDestino(c, p, d.passos);
  await antesDoEfeito(c, d);
  const req = new NextRequest(new URL(endpoint, origem), {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": chave },
    body: JSON.stringify(corpo),
  });
  const resposta = await (criar ? criarNegocio(req) : criarTarefa(req));
  exigir(
    resposta.ok,
    resposta.status >= 500
      ? incerto
      : "O CRM recusou este passo. Revise os campos e as permissões pela tela.",
  );
  const { data } = await resposta.json();
  return criar ? entidade.parse(data).id : resultadoTarefa.parse(data).task.id;
}

// Mover o card e criar sua tarefa gravam atividades. O CRM atualiza o carimbo
// do contato e o do negócio na mesma operação. Após reler o efeito, a próxima
// revisão assina esses carimbos. Os demais alvos conservam suas versões.
async function conferirProgresso(c: ContextoPlano, d: DadosDoPlano, efeito?: Passo) {
  const contatoAfetado =
    efeito?.tipo === "negocio" || efeito?.tipo === "tarefa" || efeito?.tipo === "tratamento"
      ? efeito.contato.id
      : undefined;
  let passos = d.passos;
  const conferidos = [...d.conferidos];
  if (d.publico) {
    const contatos = new Map(
      d.passos.flatMap((p) => (!("contato" in p) ? [] : [[p.contato.id, p.contato] as const])),
    );
    const atual = await selecionar(c, d.publico, d.fuso);
    const tocado = atual.find((p) => p.id === contatoAfetado);
    if (tocado) {
      const revisado = contatos.get(tocado.id);
      // Uma ficha selecionada por etiqueta pode usar o nome de preferência como rótulo.
      const rotuloRevisado =
        efeito?.tipo === "tratamento" &&
        (!efeito.campo || efeito.campo === "display_name") &&
        tocado.nome === efeito.depois;
      exigir(revisado && (revisado.nome === tocado.nome || rotuloRevisado));
      contatos.set(tocado.id, tocado);
      passos = passos.map((p) =>
        "contato" in p && p.contato.id === tocado.id ? { ...p, contato: tocado } : p,
      );
    }
    mesmo(atual, [...contatos.values()]);
  }
  const indice = d.conferidos.length;
  for (let i = 0; i < indice; i++) {
    const anterior = d.conferidos[i]!;
    const passo = passos[i]!;
    const vinculado = efeito?.tipo === "tarefa" && efeito.negocio === i && passo.tipo === "negocio";
    const atual = await verificar(c, d, passo, anterior.id, vinculado);
    if (
      vinculado ||
      (passo.tipo === "tratamento" && passo.contato.id === contatoAfetado) ||
      (passo.tipo === "ficha" && passo.id === contatoAfetado)
    ) {
      mesmo({ ...atual, versao: anterior.versao }, anterior);
      conferidos[i] = atual;
      if (passo.tipo === "negocio" && passo.existente && !passo.origem) {
        passos = [...passos];
        passos[i] = { ...passo, existente: { ...passo.existente, versao: atual.versao } };
      }
    } else mesmo(atual, anterior);
  }
  return { passos, conferidos };
}

/** Nenhuma releitura permite executar um passo. O próximo clique passa por avancar. */
export async function revisarPendentes(
  c: ContextoPlano,
  d: DadosDoPlano,
  incerto: boolean,
  renovar = false,
) {
  const passos = [...d.passos];
  const arquivos: ArquivosDaRevisao = new Map();
  await conferirProgresso(c, d, incerto ? d.passos[d.conferidos.length] : undefined);
  for (const [i, p] of d.passos.slice(d.conferidos.length).entries()) {
    const indice = d.conferidos.length + i;
    if (p.tipo === "rascunho")
      passos[indice] = await revalidarRascunho(c, p, renovar && !(incerto && i === 0));
    else if (p.tipo === "usar_fluxo") await verificar(c, d, p, p.id);
    else if (p.tipo === "espera") {
      const f = await lerFluxo(c, { id: p.id });
      exigir(
        f.nome === p.nome &&
          (f.versao === p.versao || (incerto && i === 0 && hashDoCorpo(f.original) === p.hash)),
      );
    } else if (
      [
        "publicacao",
        "regra",
        "vinculo_da_regra",
        "etiqueta_da_regra",
        "retomada",
        "agente",
      ].includes(p.tipo)
    ) {
      continue;
    } else if (p.tipo === "ficha") {
      if (incerto && i === 0) await acesso(c, "contacts");
      else {
        const { revisarFicha } = await import("./fichas-do-plano");
        await revisarFicha(c, p);
      }
    } else if (p.tipo === "negocio") {
      await acesso(c, "crm_leads");
      await acesso(c, "pipelines");
      if (incerto && i === 0) continue;
      const atual = await relerNegocio(c, p);
      exigir(
        atual.funil.id === p.funil.id &&
          atual.etapa.id === p.etapa.id &&
          atual.origem?.id === p.origem?.id &&
          (!p.existente || atual.existente?.id === p.existente.id),
      );
      if (!renovar) mesmo(p, atual);
      passos[indice] = atual;
    } else if (p.tipo === "configuracao_ia") {
      if (!(incerto && i === 0)) await revisarConfiguracao(c, p);
    } else if (p.tipo === "operacao_ia") {
      const { revisarOperacao } = await import("./revisao-da-operacao");
      if (!(incerto && i === 0)) await revisarOperacao(c, p);
    } else if (p.tipo === "apoio_inbox") {
      const { revisarApoio } = await import("./apoio-da-inbox");
      if (!(incerto && i === 0)) await revisarApoio(c, p);
    } else if (p.tipo === "registro_comercial") {
      const { revisarRegistro } = await import("./revisao-do-registro");
      if (!(incerto && i === 0)) await revisarRegistro(c, p);
    } else if (p.tipo === "alteracao_amigo") {
      const { revisarAmigo } = await import("./alteracao-amigo");
      if (!(incerto && i === 0)) await revisarAmigo(c, p);
    } else if (p.tipo === "reserva_clinica") {
      if (!(incerto && i === 0)) await revisarConsulta(c, p);
    } else if (p.tipo === "meta_mensal") {
      if (!(incerto && i === 0)) await revisarMeta(c, p);
    } else if (p.tipo === "editar_setor") {
      if (!(incerto && i === 0)) await revisarSetorDaEquipe(c, p);
    } else if (p.tipo === "responsavel_do_tipo") {
      if (!(incerto && i === 0)) await revisarResponsavel(c, p);
    } else if (p.tipo === "sugerir_campo") {
      if (!(incerto && i === 0)) await revisarCampo(c, p, arquivos);
    } else if (p.tipo === "diagnostico_comercial") {
      if (!(incerto && i === 0)) await revisarDiagnostico(c, p);
    } else if (p.tipo === "editar_tarefa") {
      if (!(incerto && i === 0)) await revisarEdicao(c, p);
    } else if (p.tipo === "configurar_atendimento") {
      if (!(incerto && i === 0)) await reverConfiguracao(c, p);
    } else if (p.tipo === "operacao_revisada") {
      if (!(incerto && i === 0)) await revisarOperacao(c, p);
    } else if (p.tipo === "etapa_do_funil") {
      if (!(incerto && i === 0)) await revisarEtapa(c, p);
    } else if (p.tipo === "versao_do_agente") {
      if (!(incerto && i === 0)) await revisarVersao(c, p);
    } else if (p.tipo === "responsavel_do_negocio") {
      if (!(incerto && i === 0)) await revisarResponsavelDoNegocio(c, p);
    } else if (p.tipo === "desfecho") {
      if (!(incerto && i === 0)) await revisarDesfecho(c, p);
    } else if (p.tipo === "compromisso") {
      if (!(incerto && i === 0)) await revisarAgenda(c, p);
    } else if (p.tipo === "selecao_prospeccao") {
      if (!(incerto && i === 0)) await revisarSelecao(c, p);
    } else if (p.tipo === "acao_campanha") {
      if (!(incerto && i === 0)) await revisarAcaoCampanha(c, p);
    } else if (p.tipo === "cadastro_comercial") {
      if (!(incerto && i === 0)) {
        const cadastros = passos
          .slice(d.conferidos.length, indice)
          .filter((anterior) => anterior.tipo === "cadastro_comercial");
        await revisarCadastro(c, p, cadastros);
      }
    } else if (p.tipo === "setor_da_conversa") {
      const repasseConferido = d.passos
        .slice(0, d.conferidos.length)
        .some(
          (anterior) =>
            anterior.tipo === "repasse" &&
            anterior.id === p.id &&
            anterior.destino === p.aposRepasse,
        );
      await revisarSetor(c, p, incerto && i === 0, repasseConferido);
    } else if (p.tipo === "repasse" || p.tipo === "nota_interna") {
      await revisarAtendimento(c, p, incerto && i === 0, i === 0);
    } else if (p.tipo === "tratamento") {
      if (incerto && i === 0) await acesso(c, "contacts");
      else await conferirTratamento(c, p, false);
    } else if (p.tipo === "tarefa") {
      await acesso(c, "crm_tasks");
      exigir((incerto && i === 0) || Date.parse(p.prazo) > Date.now());
      if (!(incerto && i === 0)) await revisarDestino(c, p, passos);
    } else throw new Impedimento(mudou);
  }
  return passos;
}

export async function avancar(
  c: ContextoPlano,
  d: DadosDoPlano,
  confirmado: boolean,
  origem: string,
) {
  let p = d.passos[d.conferidos.length];
  exigir(p);
  if (p.tipo === "negocio" || p.tipo === "tarefa") {
    const contato = p.contato;
    const indice = d.passos.findIndex((f) => f.tipo === "ficha" && f.id === contato.id);
    if (indice >= 0) {
      // Uma reserva de ID na proposta não autoriza vínculo. Exigir o recibo real da ficha.
      const recibo = d.conferidos[indice];
      exigir(recibo && recibo.id === contato.id);
      p = { ...p, contato: { ...contato, id: recibo.id, versao: recibo.versao } };
    } else exigir(contato.versao !== null);
  }
  await conferirProgresso(c, d, confirmado ? undefined : p);
  if (p.tipo === "publicacao") {
    const gravado = confirmado
      ? await publicarRevisado(c, p, origem, () => antesDoEfeito(c, d))
      : null;
    const recibo = await conferirPublicacao(c, p, gravado?.publicada);
    return montarRevisao({
      ...d,
      conferidos: [
        ...d.conferidos,
        { ...recibo, ...(gravado?.avisos.length ? { avisos: gravado.avisos } : {}) },
      ],
    });
  }
  const id = await executar(c, d, p, confirmado, origem);
  const recibo = await verificar(c, d, p, id);
  if (p.tipo === "ficha" && p.versao !== null) exigir(p.versao === recibo.versao);
  const tocaAtividade =
    p.tipo === "tratamento" ||
    p.tipo === "tarefa" ||
    (p.tipo === "negocio" && (!p.existente || p.origem));
  const atual = tocaAtividade ? await conferirProgresso(c, d, p) : d;
  return montarRevisao({ ...d, passos: atual.passos, conferidos: [...atual.conferidos, recibo] });
}
