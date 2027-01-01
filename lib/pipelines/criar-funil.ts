import type { SupabaseClient } from "@supabase/supabase-js";

import { fraseDoConflito, lerFunis } from "@/app/api/v1/pipelines/_funis";
import type { Actor } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import {
  ETAPAS_INICIAIS,
  posicaoEntre,
  slugDeFunil,
  validarNomeDeFunil,
  type FunilEditavel,
} from "@/lib/pipelines/pipeline-editing";

export interface EtapaDeNascimento {
  id?: string;
  name: string;
  slug: string;
  is_won: boolean;
  is_lost: boolean;
  description?: string | null;
  win_probability?: number | null;
  expected_duration_hours?: number | null;
}

/**
 * Cria um funil COM as etapas com que ele nasce. Uma regra só para a rota da tela e
 * para a proposta aprovada. Recusa sai como `ApiError`, com a frase da tela.
 *
 * `id` é de quem precisa reconhecer o próprio funil depois de uma queda: repetir a
 * criação esbarra na chave primária em vez de criar o segundo.
 */
export async function criarFunil(
  supabase: SupabaseClient,
  ctx: { organizationId: string; actor: Actor; apiTokenId?: string | null; requestId: string },
  entrada: {
    id?: string;
    name: string;
    description?: string | null;
    etapas?: readonly EtapaDeNascimento[];
  },
): Promise<{ pipelineId: string }> {
  const { organizationId: orgId, requestId } = ctx;
  const name = entrada.name.trim();
  const description = entrada.description?.trim() || null;

  let funis: FunilEditavel[];
  try {
    funis = await lerFunis(supabase, orgId);
  } catch (err) {
    throw new ApiError(500, "internal_error", undefined, requestId, (err as Error).message);
  }

  // ⚠️ VALIDAR ANTES DE TOCAR O BANCO. O índice único é a rede de segurança, não
  // a primeira linha: um 23505 cru não diz QUAL funil já tem esse nome.
  const veredito = validarNomeDeFunil(name, funis, null);
  if (!veredito.ok) throw new ApiError(422, "unprocessable_entity", undefined, requestId, veredito.erro);

  const row = {
    ...(entrada.id ? { id: entrada.id } : {}),
    organization_id: orgId,
    name,
    description,
    // Arquivados entram na conta do slug: `uniq_crm_pipelines_org_slug` não é parcial.
    slug: slugDeFunil(name, funis.map((f) => f.slug)),
    // No fim da lista: funil novo aparecendo no meio seria a tela decidindo por
    // quem criou. `lerFunis` vem ordenado.
    position: posicaoEntre(funis[funis.length - 1]?.position ?? null, null),
    // ⚠️ O PRIMEIRO FUNIL DA ORGANIZAÇÃO NASCE PADRÃO. Numa instalação onde o
    // gatilho de seed não rodou, a org fica sem padrão nenhum — e todo lead
    // criado sem funil escolhido não teria para onde ir. O índice do padrão é
    // parcial, então só os ativos disputam esse lugar.
    is_default: funis.filter((f) => !f.is_archived).length === 0,
  };

  const { data: criado, error } = await supabase
    .from("crm_pipelines")
    .insert(row)
    .select("id")
    .single();

  if (error) {
    const conflito = fraseDoConflito(error as { code?: string }, name);
    if (conflito) throw new ApiError(409, "state_conflict", undefined, requestId, conflito);
    throw new ApiError(500, "internal_error", undefined, requestId, error.message);
  }
  const pipelineId = (criado as { id: string }).id;

  const { error: etapasErr } = await supabase.from("crm_stages").insert(
    (entrada.etapas ?? ETAPAS_INICIAIS).map((etapa, i) => ({
      ...etapa,
      organization_id: orgId,
      pipeline_id: pipelineId,
      position: (i + 1) * 1000,
    })),
  );

  // ⚠️ COMPENSAÇÃO, PORQUE SÃO DUAS ESCRITAS SEM TRANSAÇÃO. Um funil sem etapa é
  // quadro morto: o board abre sem coluna nenhuma, não recebe negócio, e quem
  // criou não tem como saber que aquilo nasceu quebrado. O funil recém-criado
  // ainda não tem negócio, então `crm_leads_pipeline_id_fkey ON DELETE RESTRICT`
  // não atrapalha o desfazimento. A alternativa correta-por-construção seria uma
  // função SQL transacional — que custaria migration + apêndice no baseline para
  // um caso que estas três linhas cobrem.
  if (etapasErr) {
    await supabase
      .from("crm_pipelines")
      .delete()
      .eq("id", pipelineId)
      .eq("organization_id", orgId);
    throw new ApiError(
      500,
      "internal_error",
      { erro: etapasErr.message },
      requestId,
      `Não consegui criar as etapas de «${name}». Nada foi salvo — tente de novo.`,
    );
  }

  void audit({
    action: "pipeline.created",
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    actorApiTokenId: ctx.apiTokenId ?? null,
    organizationId: orgId,
    resourceType: "crm_pipeline",
    resourceId: pipelineId,
    requestId,
    metadata: { name, slug: row.slug, is_default: row.is_default },
  });

  return { pipelineId };
}
