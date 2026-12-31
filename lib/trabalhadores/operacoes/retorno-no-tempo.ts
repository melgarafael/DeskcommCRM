import { knobsDoCanal } from "@/lib/automation/janela-do-canal";
import { triggerConfigSchema, type TriggerConfig } from "@/lib/followup/api-schemas";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { comporAdiamento } from "@/lib/followup/janela-de-disparo";
import { parseCancelOnReply } from "@/lib/followup/reactivity";
import { simularNoTempo, type TrechoNoTempo } from "@/lib/followup/simular-no-tempo";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

import { lerAgentesDaSequencia, numeroParaConversaNova } from "./negocios-agente";
import type { CtxOperacao, ItemDaProposta } from "./tipos";

/** Para quem começasse agora. Nada é enviado, e ninguém entra na sequência. */
export interface RetornoNoTempo {
  inicio: string;
  fuso: string;
  /** Falso: a empresa não tem número ligado, e o horário de envio ainda não entra na conta. */
  com_numero: boolean;
  /** A primeira resposta do cliente encerra a sequência, e por isso nenhum trecho a continua. */
  resposta_encerra: boolean;
  trechos: TrechoNoTempo[];
}

/** O horário que vale é o do número e o do agente que escreveriam, lidos como o motor os lê. */
export async function retornoNoTempo(
  ctx: Pick<CtxOperacao, "admin" | "orgId">, item: Pick<ItemDaProposta, "alvo_tipo" | "alvo_id" | "depois">, inicio = new Date(),
): Promise<RetornoNoTempo | null> {
  if (item.alvo_tipo !== "fluxo_de_retorno") return null;
  const grafo = flowGraphSchema.safeParse(item.depois?.grafo);
  if (!grafo.success) return null;
  const [agente] = item.alvo_id ? await lerAgentesDaSequencia(ctx, item.alvo_id) : [];
  const canal = agente?.canais[0] ?? (await numeroParaConversaNova(ctx));
  const [knobs, empresa, versao] = await Promise.all([
    canal ? knobsDoCanal(ctx.admin, ctx.orgId, canal) : null,
    ctx.admin.from("organizations").select("timezone").eq("id", ctx.orgId).maybeSingle(),
    agente
      ? ctx.admin.from("ai_agent_versions").select("followup").eq("organization_id", ctx.orgId).eq("agent_id", agente.id).eq("status", "published").maybeSingle()
      : null,
  ]);
  const erro = empresa.error ?? versao?.error;
  if (erro) throw new Error(`horário do retorno: ${erro.message}`);
  const fuso = fusoUtilizavel((empresa.data as { timezone: string | null } | null)?.timezone);
  const followup = (versao?.data as { followup: unknown } | null)?.followup ?? null;
  const reguas = { knobs, followup, fuso: followup === null ? null : fuso };
  // Sem o espalhamento de segundos do envio: ele é sorteado na hora.
  const adiar = (quando: Date) => comporAdiamento(quando, reguas, () => 0);
  const gatilho = await gatilhoQueVale(ctx, item.depois?.gatilho);
  const respostaEncerra = parseCancelOnReply(item.depois?.gatilho);
  return {
    inicio: inicio.toISOString(), fuso, com_numero: canal !== null, resposta_encerra: respostaEncerra,
    trechos: await simularNoTempo(grafo.data, inicio, { fuso, adiar, gatilho, respostaEncerra }),
  };
}

/** A resposta só move negócio aberto, dentro do mesmo funil, e não para a perda, que pede motivo. Fora disso, ele fica onde está. */
async function gatilhoQueVale(ctx: Pick<CtxOperacao, "admin" | "orgId">, cru: unknown): Promise<TriggerConfig | null> {
  const lido = triggerConfigSchema.safeParse(cru);
  if (!lido.success) return null;
  const gatilho = lido.data;
  if (gatilho.kind !== "stage_change" || !gatilho.move_to_stage_on_reply) return gatilho;
  const { data, error } = await ctx.admin
    .from("crm_stages")
    .select("id, pipeline_id, is_lost, is_won")
    .eq("organization_id", ctx.orgId)
    .in("id", [gatilho.params.stage_id, gatilho.move_to_stage_on_reply]);
  if (error) throw new Error(`etapas do retorno: ${error.message}`);
  const etapas = (data ?? []) as { id: string; pipeline_id: string; is_lost: boolean | null; is_won: boolean | null }[];
  const de = etapas.find((x) => x.id === gatilho.params.stage_id);
  const para = etapas.find((x) => x.id === gatilho.move_to_stage_on_reply);
  const move = de && para && !de.is_lost && !de.is_won && de.pipeline_id === para.pipeline_id && !para.is_lost;
  return move ? gatilho : { ...gatilho, move_to_stage_on_reply: undefined };
}
