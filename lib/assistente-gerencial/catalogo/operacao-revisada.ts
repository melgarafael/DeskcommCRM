import "server-only";
import { prepararAtendimento, type ConsultasDeAtendimento } from "./atendimento-revisado";
import type { PassoAtendimento } from "./atendimento-revisado-schema";
import { randomUUID } from "node:crypto";
import { updateLeadHandler } from "@/app/api/v1/leads/_handler";
import { updateLeadSchema } from "@/lib/schemas/leads";
import { ApiError } from "@/lib/api/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { prepararCaptacao, conferirCaptacao } from "./captacao-do-operador";
import {
  criarEntradaPausada,
  redirecionarEntradaPausada,
  definirEntradaRevisada,
} from "@/lib/operacao/entradas-automaticas";
import { createAdminClient } from "@/lib/supabase/admin";
import { reciboDaOperacao } from "../recibo-do-operador";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { montarRevisao } from "./plano";
import {
  acesso,
  Impedimento,
  mudou,
  semDisparo,
  unico,
  type ContextoPlano,
} from "./preparar-plano";
import { localizarNegocio } from "./rotina-do-negocio";
import { alvoDoNegocio } from "./responsavel-do-negocio-schema";
import type { OperacaoRevisada, PedidoDeOperacao } from "./operacao-revisada-schema";

async function entrada(c: ContextoPlano, nome: string) {
  await acesso(c, "webhook_sources");
  const { data } = await c.db
    .from("webhook_sources")
    .select(
      "id,name,kind,is_active,updated_at,authorize_ai_on_capture,default_pipeline_id,default_stage_id",
    )
    .eq("organization_id", c.org)
    .eq("name", nome)
    .limit(2)
    .throwOnError();
  return unico(data, "Escolha uma única entrada pelo nome exato.");
}

type Edicao = Extract<OperacaoRevisada["efeito"], { acao: "editar_negocio" }>;
function patch(e: Edicao) {
  return updateLeadSchema.parse({
    ...(e.antes.titulo !== e.depois.titulo && { title: e.depois.titulo }),
    ...(e.antes.valor !== e.depois.valor && { value_cents: e.depois.valor }),
    ...(e.antes.fechamento !== e.depois.fechamento && { expected_close_date: e.depois.fechamento }),
  });
}

async function validarEdicao(c: ContextoPlano, id: string, e: Edicao) {
  if (e.antes.valor !== e.depois.valor) {
    // Antes da migração de vendas não havia valor derivado. Só essa coluna ausente admite o formato anterior.
    const { data, error } = await c.db
      .from("crm_leads")
      .select("valor_pelas_vendas")
      .eq("organization_id", c.org)
      .eq("id", id)
      .single();
    if (error && !(error.code === "42703" && error.message.includes("valor_pelas_vendas")))
      throw error;
    if (data?.valor_pelas_vendas)
      throw new Impedimento("O valor deste negócio é calculado pelas vendas registradas.");
  }
  if (!Object.keys(patch(e)).length)
    throw new Impedimento("O negócio já está com os dados solicitados.");
  await semDisparo(c, ["lead.updated"]);
}
export async function proporOperacoes(
  c: ContextoPlano,
  pedidos: PedidoDeOperacao[],
  entradas: ReadonlyMap<string, { id: string; versao: string }>,
  negocios: ReadonlyMap<string, string>,
  consultas: ConsultasDeAtendimento = new Map(),
  mensagem = "",
) {
  const ids = new Set((await catalogoDoOperador(c)).map((o) => o.id));
  const planos = [];
  for (const q of pedidos) {
    if (!ids.has(q.acao)) throw new Impedimento("Sem permissão para esta operação.");
    const base = { tipo: "operacao_revisada" as const, operacao: randomUUID() };
    let passo: OperacaoRevisada | PassoAtendimento;
    if (q.acao === "criar_entrada" || q.acao === "redirecionar_entrada")
      passo = await prepararCaptacao(c, q, entradas);
    else if (q.acao !== "estado_entrada" && q.acao !== "editar_negocio")
      passo = await prepararAtendimento(c, q, consultas, mensagem);
    else if (q.acao === "estado_entrada") {
      const referencia = entradas.get(q.entrada);
      if (!referencia) throw new Impedimento("Consulte primeiro a lista de entradas.");
      const x = await entrada(c, q.nome);
      if (referencia.id !== x.id || referencia.versao !== x.updated_at)
        throw new Impedimento(mudou);
      if (x.is_active === q.ativa) throw new Impedimento("A entrada já está no estado solicitado.");
      passo = {
        ...base,
        id: x.id,
        versao: x.updated_at,
        efeito: {
          acao: q.acao,
          nome: x.name,
          ativa: q.ativa,
          tipo: x.kind,
          autoriza_ia: x.authorize_ai_on_capture,
          funil: x.default_pipeline_id,
          etapa: x.default_stage_id,
        },
      };
    } else {
      const alvo = alvoDoNegocio.parse({ negocio: q.negocio, pessoa: q.pessoa, regra: null });
      const v = negocios.get(JSON.stringify(alvo));
      if (!v) throw new Impedimento("Consulte o negócio antes de editar.");
      const x = await localizarNegocio(c, alvo);
      if (v !== JSON.stringify([x.id, x.updated_at, null])) throw new Impedimento(mudou);
      if (x.status !== "open" || x.owner_agent_id)
        throw new Impedimento("Escolha um negócio aberto sem agente atribuído.");
      if (q.valor_centavos !== null && (!x.currency || q.moeda !== x.currency))
        throw new Impedimento("Confirme o valor na moeda do negócio.");
      const antes = { titulo: x.title, valor: x.value_cents, fechamento: x.expected_close_date };
      const efeito: Edicao = {
        acao: q.acao,
        pessoa: x.pessoa,
        contato: x.contact_id,
        funil: x.pipeline_id,
        etapa: x.stage_id,
        vendedor: x.owner_user_id,
        moeda: x.currency,
        antes,
        depois: {
          titulo: q.novo_titulo ?? antes.titulo,
          valor: q.valor_centavos ?? antes.valor,
          fechamento: q.fechamento ?? antes.fechamento,
        },
      };
      await validarEdicao(c, x.id, efeito);
      passo = { ...base, id: x.id, versao: x.updated_at, efeito };
    }
    planos.push(
      montarRevisao({
        id: randomUUID(),
        org: c.org,
        usuario: c.usuario,
        via_catalogo: true,
        fuso: "UTC",
        publico: null,
        vence: new Date(Date.now() + 900000).toISOString(),
        passos: [passo],
        conferidos: [],
      }),
    );
  }
  return planos;
}
async function conferirEstado(c: ContextoPlano, p: OperacaoRevisada, feito: boolean) {
  const e = p.efeito;
  if ("destino" in e) return conferirCaptacao(c, p, e, feito);
  if (e.acao === "estado_entrada") {
    const x = await entrada(c, e.nome);
    if (
      x.id !== p.id ||
      x.kind !== e.tipo ||
      x.default_pipeline_id !== e.funil ||
      x.default_stage_id !== e.etapa ||
      x.authorize_ai_on_capture !== e.autoriza_ia ||
      x.is_active !== (feito ? e.ativa : !e.ativa) ||
      (x.updated_at === p.versao) === feito
    )
      throw new Impedimento(mudou);
  } else {
    const x = await localizarNegocio(c, { id: p.id });
    const v = feito ? e.depois : e.antes;
    if (
      x.title !== v.titulo ||
      x.value_cents !== v.valor ||
      x.currency !== e.moeda ||
      x.expected_close_date !== v.fechamento ||
      x.pessoa !== e.pessoa ||
      x.contact_id !== e.contato ||
      x.pipeline_id !== e.funil ||
      x.stage_id !== e.etapa ||
      x.status !== "open" ||
      x.owner_user_id !== e.vendedor ||
      x.owner_agent_id ||
      (x.updated_at === p.versao) === feito
    )
      throw new Impedimento(mudou);
    if (!feito) await validarEdicao(c, p.id, e);
  }
}
export function revisarOperacao(c: ContextoPlano, p: OperacaoRevisada) {
  return conferirEstado(c, p, false);
}
export async function gravarOperacao(
  c: ContextoPlano,
  p: OperacaoRevisada,
  antes: () => Promise<void>,
) {
  const e = p.efeito;
  const auth = await acesso(c, e.acao === "editar_negocio" ? "crm_leads" : "webhook_sources");
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  await revisarOperacao(c, p);
  const actor = { type: "user" as const, id: c.usuario, role: auth.org.role };
  await antes();
  try {
    if ("destino" in e) {
      const deps = {
        supabase: createAdminClient(),
        organizationId: c.org,
        actor,
        requestId: p.operacao,
      };
      const alvo = {
        default_pipeline_id: e.destino.funil.id,
        default_stage_id: e.destino.etapa.id,
      };
      if (e.acao === "criar_entrada")
        await criarEntradaPausada(deps, p.id, { name: e.nome, ...alvo });
      else await redirecionarEntradaPausada(deps, { id: p.id, versao: p.versao, ...alvo });
    } else if (e.acao === "estado_entrada") {
      await definirEntradaRevisada(
        { supabase: createAdminClient(), organizationId: c.org, actor, requestId: p.operacao },
        { id: p.id, ativa: e.ativa, versao: p.versao },
      );
    } else {
      await updateLeadHandler(
        c.db,
        { organization_id: c.org, actor, requestId: p.operacao, idioma: auth.user.idioma },
        p.id,
        patch(e),
        {
          revisaoSemDono: {
            versao: p.versao,
            contato: e.contato,
            etapa: e.etapa,
            funil: e.funil,
            ...(e.vendedor ? { vendedorAnterior: e.vendedor } : {}),
          },
        },
      );
    }
  } catch (err) {
    if (err instanceof ApiError && [403, 404, 409, 422].includes(err.status))
      throw new Impedimento(mudou);
    throw err;
  }
}
export async function conferirOperacao(c: ContextoPlano, p: OperacaoRevisada) {
  await conferirEstado(c, p, true);
  return p.efeito.acao !== "editar_negocio"
    ? reciboDaOperacao(
        c,
        p.operacao,
        "webhook_source",
        p.efeito.acao === "criar_entrada" ? "webhook.source_created" : "webhook.source_updated",
        p.id,
      )
    : reciboDaOperacao(c, p.operacao, "crm_lead", "lead.updated", p.id);
}
