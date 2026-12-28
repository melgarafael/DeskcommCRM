import "server-only";
import type { z } from "zod";
import { countLeadsHandler } from "@/app/api/v1/leads/_handler";
import { carregarPrevisao, type Balde } from "@/lib/leads/previsao";
import { carregaRadarDeRisco } from "@/lib/leads/radar-de-risco";
import {
  acesso,
  buscarFunilAtivo,
  Impedimento,
  termo,
  unico,
  type ContextoPlano,
} from "./preparar-plano";
import type { leituraDeGestao } from "./gestao-da-empresa-schema";

type Pedido = Extract<
  z.infer<typeof leituraDeGestao>,
  { area: "contagem_de_negocios" | "previsao" | "risco" }
>;

// O motor mantém bruto e ponderado também na raiz por compatibilidade.
// Um único par por parcela evita contar o mesmo valor duas vezes.
function parcelas({ moeda, n, unico, recorrente_mensal }: Balde) {
  return { moeda, negocios: n, unico, recorrente_mensal };
}

export async function indicadoresDoOperador(c: ContextoPlano, p: Pedido) {
  if (p.area === "risco") {
    const auth = await acesso(c, "leads_at_risk");
    const radar = await carregaRadarDeRisco(c.db, {
      organizationId: c.org,
      humanRole: auth.org.role,
      minHours: p.horas_minimas ?? undefined,
      // As contagens nativas precedem o corte da lista. Nomes ficam em consultar_fila.
      limit: 1,
    });
    return {
      escopo:
        "Recorte do Radar, sujeito ao limite de varredura da tela. As filas podem se sobrepor.",
      horas_minimas: p.horas_minimas,
      negocios_no_radar: radar.total,
      por_risco: radar.counts,
      demandas_sem_proximo_passo: radar.total_sem_proximo_passo,
      propostas_vencidas_sem_retomada: radar.propostas_vencidas_sem_retomada.length,
      propostas_esperando_revisao: radar.propostas_esperando_revisao.length,
    };
  }

  await acesso(c, "crm_leads");
  if (p.area === "previsao") {
    await acesso(c, "pipeline_forecast");
    const funil = await buscarFunilAtivo(c, p.funil);
    const previsao = await carregarPrevisao(c.db, {
      organizationId: c.org,
      pipelineId: funil.id,
      requestId: c.requestId,
    });
    const meses = previsao.meses.filter((m) => !p.mes || m.mes === p.mes);
    return {
      funil: funil.name,
      fonte: previsao.fonte,
      parcial: previsao.truncado === true,
      mes_solicitado: p.mes,
      fechamento_previsto: meses.slice(0, 24).map((m) => ({ mes: m.mes, ...parcelas(m) })),
      linhas_mensais_omitidas: Math.max(0, meses.length - 24),
      funil_inteiro: {
        totais_com_probabilidade: previsao.totais.map(parcelas),
        vencidos_ja_incluidos: previsao.vencidos.map(parcelas),
        sem_data_ja_incluidos: previsao.sem_data.map(parcelas),
        fora_da_previsao_sem_probabilidade: previsao.sem_probabilidade.map(parcelas),
        recorrencia_nao_mensal: previsao.recorrencia_nao_mensal,
      },
    };
  }

  if (!p.funil && (p.etapa || p.por_etapa))
    throw new Impedimento("Qual é o nome do funil dessas etapas?");
  if (p.etapa && p.por_etapa)
    throw new Impedimento("Escolha uma etapa ou peça a distribuição por etapas.");
  const funil = p.funil ? await buscarFunilAtivo(c, p.funil) : null;
  let etapa: { id: string; name: string } | undefined;
  const nomes = new Map<string, string>();
  if (funil && (p.etapa || p.por_etapa)) {
    const etapas = c.db
      .from("crm_stages")
      .select("id,name")
      .eq("organization_id", c.org)
      .eq("pipeline_id", funil.id);
    if (p.etapa) {
      const { data } = await etapas
        .eq("is_archived", false)
        .ilike("name", termo(p.etapa))
        .limit(2)
        .throwOnError();
      etapa = unico(data, "Qual é o nome exato da etapa nesse funil?");
    } else {
      // O contador nativo faz uma consulta por etapa, incluindo arquivadas.
      const { data } = await etapas.limit(31).throwOnError();
      if (data.length > 30)
        throw new Impedimento("Este funil tem muitas etapas. Qual delas deseja conferir?");
      for (const e of data) nomes.set(e.id, e.name);
    }
  }
  const r = await countLeadsHandler(
    c.db,
    {
      organization_id: c.org,
      actor: { type: "user", id: c.usuario },
      requestId: c.requestId,
    },
    {
      pipeline_id: funil?.id,
      stage_id: etapa?.id,
      status: p.situacao ?? undefined,
      por_etapa: p.por_etapa,
    },
  );
  return {
    funil: funil?.name ?? null,
    etapa: etapa?.name ?? null,
    situacao: p.situacao,
    total_de_negocios: r.total,
    por_situacao: r.by_status,
    por_etapa: r.por_etapa?.map((e) => {
      const nome = nomes.get(e.stage_id);
      if (!nome) throw new Impedimento("As etapas mudaram. Consulte o funil novamente.");
      return { etapa: nome, total: e.total };
    }),
  };
}
