import "server-only";
import { randomUUID } from "node:crypto";
import { ApiError } from "@/lib/api/types";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { lerFunil, criarEtapa, atualizarEtapa, arquivarEtapa } from "@/lib/leads/stage-operations";
import { validarNomeDeEtapa } from "@/lib/leads/stage-editing";
import { reciboDaOperacao } from "../recibo-do-operador";
import {
  acesso,
  buscarFunilAtivo,
  Impedimento,
  mudou,
  unico,
  type ContextoPlano,
} from "./preparar-plano";
import type { Etapa } from "./mudancas-schema";
async function estado(c: ContextoPlano, nome: string) {
  const funil = await buscarFunilAtivo(c, nome);
  const etapas = await lerFunil(c.db, c.org, funil.id);
  if (!etapas) throw new Impedimento(mudou);
  return { funil, etapas };
}
export async function prepararEtapa(
  c: ContextoPlano,
  pedido: Etapa["pedido"],
  operacao: string = randomUUID(),
): Promise<Etapa> {
  const { funil, etapas } = await estado(c, pedido.funil);
  const alvo =
    pedido.acao === "criar_etapa"
      ? null
      : unico(
          etapas.filter((e) => !e.is_archived && e.name === pedido.atual),
          "Informe o nome exato de uma etapa ativa desse funil.",
        );
  if (pedido.acao === "arquivar_etapa") {
    if (
      !alvo ||
      alvo.is_won ||
      alvo.is_lost ||
      alvo.agent_id ||
      etapas.filter((e) => !e.is_archived && !e.is_won && !e.is_lost).length <= 1
    )
      throw new Impedimento(
        "Preserve as etapas de desfecho, as vinculadas a agentes e ao menos uma etapa aberta.",
      );
    await acesso(c, "crm_leads");
    const { data } = await c.db
      .from("crm_leads")
      .select("id")
      .eq("organization_id", c.org)
      .eq("pipeline_id", funil.id)
      .eq("stage_id", alvo.id)
      .limit(1)
      .throwOnError();
    if (data.length)
      throw new Impedimento(
        "Escolha primeiro o destino dos negócios desta etapa. Não vou movê-los ao arquivar.",
      );
  } else {
    const v = validarNomeDeEtapa(pedido.novo, etapas, alvo?.id ?? null);
    if (!v.ok || alvo?.name === pedido.novo)
      throw new Impedimento(v.ok ? "Essa etapa já tem esse nome." : v.erro);
  }
  return {
    tipo: "etapa_do_funil",
    pedido,
    id: funil.id,
    alvo: alvo?.id ?? null,
    impressao: hashDoCorpo({ funil, etapas }),
    operacao,
  };
}
export async function revisarEtapa(c: ContextoPlano, p: Etapa) {
  const r = await prepararEtapa(c, p.pedido, p.operacao);
  if (r.id !== p.id || r.alvo !== p.alvo || r.impressao !== p.impressao)
    throw new Impedimento(mudou);
}
export async function gravarEtapa(c: ContextoPlano, p: Etapa, antes: () => Promise<void>) {
  const auth = await acesso(c, "pipelines");
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  await revisarEtapa(c, p);
  const deps = {
    supabase: c.db,
    organizationId: c.org,
    actor: { type: "user" as const, id: c.usuario, role: auth.org.role },
    requestId: p.operacao,
  };
  const pipelineId = p.id;
  await antes();
  try {
    if (p.pedido.acao === "criar_etapa")
      await criarEtapa(deps, { pipelineId, nome: p.pedido.novo });
    else if (p.pedido.acao === "renomear_etapa")
      await atualizarEtapa(deps, { pipelineId, stageId: p.alvo!, pedido: { name: p.pedido.novo } });
    else await arquivarEtapa(deps, { pipelineId, stageId: p.alvo!, destinoId: null });
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) throw new Impedimento(mudou);
    throw e;
  }
}
export async function conferirEtapa(c: ContextoPlano, p: Etapa) {
  const { funil, etapas } = await estado(c, p.pedido.funil);
  const acao = {
    criar_etapa: "pipeline.stage_created",
    renomear_etapa: "pipeline.stage_updated",
    arquivar_etapa: "pipeline.stage_archived",
  }[p.pedido.acao];
  const r = await reciboDaOperacao(c, p.operacao, "crm_stage", acao, p.alvo ?? undefined);
  const etapa = etapas.find((e) => e.id === r.id);
  if (
    funil.id !== p.id ||
    !etapa ||
    (p.pedido.acao === "arquivar_etapa"
      ? !etapa.is_archived
      : etapa.is_archived || etapa.name !== p.pedido.novo)
  )
    throw new Impedimento(mudou);
  return r;
}
