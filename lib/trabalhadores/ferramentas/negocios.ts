import { z } from "zod";

import { codificarCursor, decodificarCursor } from "@/lib/campanhas/schemas";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";

import { ler, semPessoal } from "../analise/banco";
import { quemTemProximoPasso } from "../metricas/calcular";
import { exigirNoRecorte, negociosAoAlcance } from "./alcance";
import { RecusaDoServico, type ServicosDoTrabalhador } from "./servicos";

const SITUACAO = { aberto: "open", ganho: "won", perdido: "lost" } as const;
const POR_LEITURA = 200;
/** Teto de páginas numa chamada: com o cursor, a próxima continua de onde esta parou. */
const LEITURAS = 10;
const DIA_MS = 86_400_000;
const posicao = z.strictObject({ created_at: z.iso.datetime({ offset: true }), id: z.uuid() });

interface Lido {
  id: string;
  title: string | null;
  pipeline_id: string;
  stage_id: string;
  contact_id: string | null;
  value_cents: number | null;
  currency: string | null;
  last_activity_at: string | null;
  created_at: string;
}

/** Do mais antigo para o mais novo. Contato pessoal, anonimizado e negócio não comercial ficam fora, como nos números. */
export const buscarNegocios: ServicosDoTrabalhador["buscarNegocios"] = async (ctx, filtro) => {
  const { admin, orgId } = ctx;
  const inicial = filtro.cursor ? posicao.safeParse(decodificarCursor(filtro.cursor)) : null;
  if (inicial && !inicial.success) throw new RecusaDoServico("cursor_invalido", "Mande o cursor como veio na resposta anterior, ou nenhum.");
  const recorte = await exigirNoRecorte(ctx, filtro, { funil: filtro.pipeline_id });
  const agora = new Date();
  const paradoDesde = filtro.parado_ha_dias ? new Date(agora.getTime() - filtro.parado_ha_dias * DIA_MS).toISOString() : null;
  const temPasso = filtro.sem_proximo_passo === undefined ? null : await quemTemProximoPasso(admin, orgId, agora);
  if (filtro.sem_proximo_passo !== undefined && !temPasso) {
    throw new RecusaDoServico("leitura_cortada", "Há registros demais para saber quem tem próximo passo. Busque sem sem_proximo_passo.");
  }

  const achados: Lido[] = [];
  let ponto = inicial?.data ?? null;
  let acabou = false;
  for (let vez = 0; vez < LEITURAS && !acabou && achados.length < filtro.limite; vez += 1) {
    let consulta = semPessoal(admin)
      .from("crm_leads").select("id, title, pipeline_id, stage_id, contact_id, value_cents, currency, last_activity_at, created_at")
      .eq("organization_id", orgId).eq("status", SITUACAO[filtro.situacao]).is("nao_comercial_em", null);
    if (recorte.pipeline_id) consulta = consulta.eq("pipeline_id", recorte.pipeline_id);
    if (filtro.etapa_id) consulta = consulta.eq("stage_id", filtro.etapa_id);
    if (paradoDesde) {
      consulta = consulta.or(`last_activity_at.lte.${paradoDesde},and(last_activity_at.is.null,created_at.lte.${paradoDesde})`);
    }
    if (ponto) consulta = consulta.or(`created_at.gt.${ponto.created_at},and(created_at.eq.${ponto.created_at},id.gt.${ponto.id})`);
    const linhas = await ler<Lido[]>("negócios", consulta.order("created_at").order("id").limit(POR_LEITURA));
    acabou = linhas.length < POR_LEITURA;
    const visiveis = await negociosAoAlcance(ctx, linhas.map((l) => l.id), recorte);
    for (const l of linhas) {
      if (achados.length === filtro.limite) {
        acabou = false;
        break;
      }
      ponto = { created_at: l.created_at, id: l.id };
      if (visiveis.has(l.id) && (!temPasso || temPasso(l) !== filtro.sem_proximo_passo)) achados.push(l);
    }
  }

  const etapas = await buscaEmLotes<{ id: string; name: string }>([...new Set(achados.map((l) => l.stage_id))], (lote) =>
    admin.from("crm_stages").select("id, name").eq("organization_id", orgId).in("id", lote),
  );
  if (etapas.error) throw new Error(`etapas: ${etapas.error.message}`);
  const nome = new Map(etapas.data.map((e) => [e.id, e.name]));
  return {
    negocios: achados.map((l) => ({
      negocio_id: l.id, titulo: l.title, pipeline_id: l.pipeline_id, etapa_id: l.stage_id, etapa: nome.get(l.stage_id) ?? null,
      valor_cents: l.value_cents, moeda: l.currency, parado_desde: l.last_activity_at ?? l.created_at,
    })),
    cursor: acabou || !ponto ? null : codificarCursor(ponto),
    // Só se sabe o total quando a busca coube inteira nesta chamada.
    total: acabou && !filtro.cursor ? achados.length : null,
  };
};
