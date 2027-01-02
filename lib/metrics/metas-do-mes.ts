/**
 * A LEITURA DA META DO MÊS — a única régua para o painel «Meta do mês» do
 * Desempenho (GET /api/v1/metrics/metas) e para o modo TV da mesma tela.
 *
 * ─── Por que a conta saiu da rota ───────────────────────────────────────────
 *
 * A TV da #6429 (decisão A') deixou de ser página própria: virou modo TV do
 * Desempenho, em tela cheia, e precisa mostrar os MESMOS números do painel
 * «Meta do mês». Se a TV tivesse a própria leitura, as duas telas poderiam
 * discordar na mesma hora (foi o defeito apontado no CR: a TV projetava por
 * `vendido ÷ dias corridos × dias do mês` e o painel por
 * `realizado ÷ fração decorrida`). As duas pontas passam a chamar ESTA função:
 * a rota para o navegador e a página de servidor do modo TV para a TV.
 *
 * ─── O que continua valendo da rota ─────────────────────────────────────────
 *
 * `won` + `closed_at` em `[de, ate)`, contagem por `count: "exact"` (nunca
 * linhas no teto do `max_rows`) para quantidade, soma paginada em centavos para
 * valor, moeda da organização, projeção `projetarFimDaJanela`, e a meta de
 * vendedor agrupada por setor em `lojas` (regra em `meta-por-loja.ts`).
 *
 * Na meta em valor, a venda registrada conta pelo DIA dela, como no Painel de
 * vendas, e o negócio que tem uma não conta de novo (`meta-em-valor.ts`).
 *
 * `lojas` é ADITIVO: `metas` e `valores_do_periodo` continuam exatamente como
 * os consumidores já conheciam.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  INDICADORES_DE_META,
  type IndicadorDeMeta,
  type VendaDaMeta,
  normalizarIndicador,
  progressoDaMeta,
  projetarFimDaJanela,
  somarValorRealizado,
} from "@/lib/metrics/meta-em-valor";
import { moedaDaOrganizacao } from "@/lib/metrics/moeda-da-organizacao";
import { datasDaJanela } from "@/lib/metrics/periodo-do-desempenho";
import { type NegocioComValor, separarValoresDoPeriodo } from "@/lib/metrics/valores-do-periodo";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginado } from "@/lib/supabase/pagina";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { agruparMetasPorLoja, type MetaDaLoja, type SetorComMembros } from "./meta-por-loja";

export interface MetaCalculada {
  id: string;
  escopo: "empresa" | "funil" | "vendedor";
  indicador: IndicadorDeMeta;
  pipeline_id: string | null;
  pipeline_nome: string | null;
  vendedor_id: string | null;
  moeda: string | null;
  alvo: number;
  realizado: number;
  percentual: number;
  falta: number;
  atingida: boolean;
  projecao: number | null;
  realizado_truncado: boolean;
}

export interface ResultadoDasMetas {
  metas: MetaCalculada[];
  lojas: MetaDaLoja[];
  valores_do_periodo: ReturnType<typeof separarValoresDoPeriodo>;
  truncado: boolean;
}

/** O motivo que a rota devolve em `details.motivo`, quando a falha tem um. */
export type MotivoDaFalhaDasMetas = "moeda_da_organizacao_indisponivel";

export type FalhaDasMetas = { ok: false; mensagem: string; motivo?: MotivoDaFalhaDasMetas };
export type RetornoDasMetas = ({ ok: true } & ResultadoDasMetas) | FalhaDasMetas;

type NegocioDaLeitura = NegocioComValor & {
  pipeline_id?: string | null;
  owner_user_id?: string | null;
  valor_pelas_vendas?: boolean | null;
};

interface VendaCrua {
  lead_id: string | null;
  contact_id: string | null;
  valor_cents: number | string;
  currency: string;
  created_by: string | null;
}

interface DonoDaVenda {
  id: string;
  pipeline_id?: string | null;
  owner_user_id?: string | null;
}

interface MetaCrua {
  id: string;
  periodo: string;
  indicador: string;
  pipeline_id: string | null;
  vendedor_id: string | null;
  alvo: number | string;
}

interface LinhaCrua {
  id: string;
  name: string;
}

interface SetorCru {
  id: string;
  name: string | null;
}

interface MembroCru {
  sector_id: string;
  user_id: string;
}

/**
 * As vendas registradas com dia na janela, com o funil e o vendedor do negócio.
 *
 * O negócio (ou o contato, na venda sem negócio) é lido na tabela DELE, e a
 * venda cujo dono quem pede não enxerga fica de fora: é o recorte que os ganhos
 * já têm, na RLS da sessão e no cliente do token, que esconde contato pessoal só
 * na tabela base da leitura (`lib/supabase/sem-pessoal.ts`), nunca num embed.
 */
async function lerVendasDaJanela(
  supabase: SupabaseClient,
  orgId: string,
  janela: { from: string; to: string },
  periodo: string,
): Promise<{ vendas: VendaDaMeta[]; truncado: boolean; erro: string | null }> {
  const { data: org } = await supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  const dias = datasDaJanela(
    { from: new Date(janela.from), to: new Date(janela.to) },
    fusoUtilizavel(org?.timezone),
  );
  // A janela do painel é o mês do APARELHO; a venda registrada tem só o dia.
  // Levados ao fuso da organização, os limites de dois meses seguidos dividiam
  // um dia quando o aparelho estava em outro fuso, e a venda dele contava nos
  // dois meses. O dia da venda fica dentro do mês DA META (`periodo`).
  const fimDoMes = new Date(Date.UTC(Number(periodo.slice(0, 4)), Number(periodo.slice(5, 7)), 0))
    .toISOString()
    .slice(0, 10);
  const de = dias.de > periodo ? dias.de : periodo;
  const ate = dias.ate < fimDoMes ? dias.ate : fimDoMes;
  const leitura = await lerPaginado<VendaCrua>((inicio, fim, contar) =>
    supabase
      .from("vendas_registradas")
      .select("lead_id, contact_id, valor_cents, currency, created_by", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId)
      .gte("data", de)
      .lte("data", ate)
      .order("data", { ascending: false })
      .order("id", { ascending: false })
      .range(inicio, fim),
  );
  if (leitura.erro) return { vendas: [], truncado: false, erro: `vendas_registradas: ${leitura.erro}` };

  const unicos = (ids: Array<string | null>) => [...new Set(ids.filter((id): id is string => id !== null))];
  const [negocios, contatos] = await Promise.all([
    buscaEmLotes<DonoDaVenda>(unicos(leitura.linhas.map((v) => v.lead_id)), (lote) =>
      supabase.from("crm_leads").select("id, pipeline_id, owner_user_id").eq("organization_id", orgId).in("id", lote),
    ),
    buscaEmLotes<DonoDaVenda>(
      unicos(leitura.linhas.map((v) => (v.lead_id === null ? v.contact_id : null))),
      (lote) => supabase.from("contacts").select("id").eq("organization_id", orgId).in("id", lote),
    ),
  ]);
  const erro = negocios.error ?? contatos.error;
  if (erro) return { vendas: [], truncado: false, erro: `vendas_registradas: ${erro.message}` };

  const negocioPorId = new Map(negocios.data.map((n) => [n.id, n]));
  const contatosLidos = new Set(contatos.data.map((c) => c.id));
  const vendas: VendaDaMeta[] = [];
  for (const venda of leitura.linhas) {
    const negocio = venda.lead_id === null ? undefined : negocioPorId.get(venda.lead_id);
    if (!negocio && (venda.lead_id !== null || !contatosLidos.has(venda.contact_id ?? ""))) continue;
    vendas.push({
      valor_cents: Number(venda.valor_cents),
      currency: venda.currency,
      pipeline_id: negocio?.pipeline_id ?? null,
      vendedor_id: negocio ? (negocio.owner_user_id ?? null) : venda.created_by,
    });
  }
  return { vendas, truncado: leitura.truncado, erro: null };
}

export async function lerMetasDoMes(entrada: {
  supabase: SupabaseClient;
  orgId: string;
  /** Instante inicial da janela (ISO), inclusivo. */
  de: string;
  /** Instante final da janela (ISO), exclusivo. */
  ate: string;
  /** O mês da meta, como `YYYY-MM-01` (o mês do TEXTO da janela pedida). */
  periodo: string;
  agora: Date;
  nomeDaOrganizacao?: string | null;
}): Promise<RetornoDasMetas> {
  const { supabase, orgId, de, ate, periodo, agora } = entrada;

  // As metas do MÊS (o da janela) na organização ativa. `pipeline_id is null` é
  // a meta da empresa e vem primeiro; metas por funil (fatia seguinte) também
  // são lidas se existirem — mostrar o que está gravado é mais honesto do que
  // esconder por causa do recorte da fatia.
  const { data: metasCruas, error: erroMetas } = await supabase
    .from("crm_metas")
    .select("id, periodo, indicador, pipeline_id, vendedor_id, alvo")
    .eq("organization_id", orgId)
    .eq("periodo", periodo)
    .in("indicador", [...INDICADORES_DE_META]);
  if (erroMetas) {
    return { ok: false, mensagem: `crm_metas: ${erroMetas.message}` };
  }
  const metas = (metasCruas ?? []) as MetaCrua[];

  const funisComMeta = metas.map((m) => m.pipeline_id).filter((p): p is string => Boolean(p));
  let nomesDeFunil = new Map<string, string>();
  if (funisComMeta.length > 0) {
    const { data: funis, error } = await supabase
      .from("crm_pipelines")
      .select("id, name")
      .eq("organization_id", orgId);
    if (error) return { ok: false, mensagem: `crm_pipelines: ${error.message}` };
    nomesDeFunil = new Map(((funis ?? []) as LinhaCrua[]).map((f) => [f.id, f.name]));
  }

  // ─── Os ganhos da janela, em LINHAS, para VALOR e para as duas parcelas ──
  const moeda = await moedaDaOrganizacao(orgId);
  const leituraDeValores = await lerPaginado<NegocioDaLeitura>((inicio, fim, contar) =>
    supabase
      .from("crm_leads")
      .select(
        "status, closed_at, pipeline_id, owner_user_id, currency, value_cents, recurring_value_cents, recurring_period, valor_pelas_vendas",
        contar ? { count: "exact" } : undefined,
      )
      .eq("organization_id", orgId)
      .eq("status", "won")
      .gte("closed_at", de)
      .lt("closed_at", ate)
      .order("closed_at", { ascending: false })
      .order("id", { ascending: false })
      .range(inicio, fim),
  );
  if (leituraDeValores.erro) {
    return { ok: false, mensagem: `crm_leads: valores do período: ${leituraDeValores.erro}` };
  }

  const janela = { from: de, to: ate };
  const registradas = metas.some((m) => normalizarIndicador(m.indicador) === "valor_vendido")
    ? await lerVendasDaJanela(supabase, orgId, janela, periodo)
    : { vendas: [], truncado: false, erro: null };
  if (registradas.erro) return { ok: false, mensagem: registradas.erro };

  const saida: MetaCalculada[] = [];
  for (const meta of metas) {
    const alvo = Number(meta.alvo);
    const indicador = normalizarIndicador(meta.indicador);
    // Linha impossível pelo schema (`crm_metas_alvo_positivo`, `alvo > 0`):
    // se chegar aqui, NÃO se inventa percentual nem se mostra 0% — a resposta
    // é uma falha de dados, não uma medida.
    if (!Number.isInteger(alvo) || alvo <= 0) {
      return {
        ok: false,
        mensagem: `crm_metas: alvo inválido (${String(meta.alvo)}) na meta ${meta.id}`,
      };
    }

    let realizado: number;
    if (indicador === "valor_vendido") {
      // The target is denominated in the organization's currency. A missing
      // currency read cannot establish which deals contribute to that target.
      if (moeda === null) {
        return {
          ok: false,
          motivo: "moeda_da_organizacao_indisponivel",
          mensagem: `organizations: moeda indisponível para a meta em valor ${meta.id}`,
        };
      }
      // A MESMA régua de janela da contagem, aplicada de novo sobre as linhas:
      // `won` + `closed_at` em `[from, to)`. O recorte por vendedor e por funil
      // é o da meta — nada de janela própria. A venda registrada entra pelo dia
      // dela, nos mesmos dias da janela.
      realizado = somarValorRealizado({
        negocios: leituraDeValores.linhas,
        vendas: registradas.vendas,
        janela,
        moeda,
        pipelineId: meta.pipeline_id,
        vendedorId: meta.vendedor_id,
      }).centavos;
    } else {
      let consulta = supabase
        .from("crm_leads")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .eq("status", "won")
        .gte("closed_at", de)
        .lt("closed_at", ate);
      if (meta.pipeline_id) consulta = consulta.eq("pipeline_id", meta.pipeline_id);
      if (meta.vendedor_id) consulta = consulta.eq("owner_user_id", meta.vendedor_id);

      const { count, error } = await consulta;
      if (error) return { ok: false, mensagem: `crm_leads: ${error.message}` };
      realizado = count ?? 0;
    }

    const progresso = progressoDaMeta({ alvo, realizado });

    saida.push({
      id: meta.id,
      // O vendedor manda no rótulo: a meta dele é a mais estreita das três.
      escopo: meta.vendedor_id ? "vendedor" : meta.pipeline_id ? "funil" : "empresa",
      indicador,
      pipeline_id: meta.pipeline_id,
      pipeline_nome: meta.pipeline_id ? (nomesDeFunil.get(meta.pipeline_id) ?? null) : null,
      vendedor_id: meta.vendedor_id,
      moeda: indicador === "valor_vendido" ? moeda : null,
      alvo,
      realizado,
      percentual: progresso.percentual,
      falta: progresso.falta,
      atingida: progresso.atingida,
      projecao: projetarFimDaJanela({ realizado, janela, agora }),
      realizado_truncado:
        indicador === "valor_vendido" && (leituraDeValores.truncado || registradas.truncado),
    });
  }

  const valoresDoPeriodo = separarValoresDoPeriodo({
    negocios: leituraDeValores.linhas,
    janela,
    moedaDaOrganizacao: moeda,
    truncado: leituraDeValores.truncado,
  });

  // ─── As lojas (setores) — só quando há meta de vendedor para agrupar ──────
  let lojas: MetaDaLoja[] = [];
  if (saida.some((m) => m.escopo === "vendedor")) {
    const [setoresQ, membrosQ] = await Promise.all([
      supabase.from("attendant_sectors").select("id, name").eq("organization_id", orgId),
      supabase
        .from("attendant_sector_members")
        .select("sector_id, user_id")
        .eq("organization_id", orgId),
    ]);
    if (setoresQ.error || membrosQ.error) {
      return {
        ok: false,
        mensagem: `setores: ${(setoresQ.error ?? membrosQ.error)?.message ?? "erro desconhecido"}`,
      };
    }
    const membrosPorSetor = new Map<string, string[]>();
    for (const m of (membrosQ.data ?? []) as MembroCru[]) {
      if (!m.sector_id || !m.user_id) continue;
      const atual = membrosPorSetor.get(m.sector_id) ?? [];
      atual.push(m.user_id);
      membrosPorSetor.set(m.sector_id, atual);
    }
    const setores: SetorComMembros[] = ((setoresQ.data ?? []) as SetorCru[])
      .filter((s) => typeof s.id === "string" && s.id !== "")
      .map((s) => ({ id: s.id, name: s.name, membros: membrosPorSetor.get(s.id) ?? [] }));
    lojas = agruparMetasPorLoja({
      metas: saida.map((m) => ({
        escopo: m.escopo,
        indicador: m.indicador,
        vendedor_id: m.vendedor_id,
        alvo: m.alvo,
        realizado: m.realizado,
      })),
      setores,
      janela,
      agora,
      nomeDaOrganizacao: entrada.nomeDaOrganizacao ?? null,
    });
  }

  return {
    ok: true,
    metas: saida,
    lojas,
    valores_do_periodo: valoresDoPeriodo,
    truncado: leituraDeValores.truncado,
  };
}
