import { query, queryOne } from "@/lib/db";
import type { JanelaDoRelatorio } from "@/lib/relatorios/janela";
import { montarPainelDeVendas, type NegocioDoPainel, type VendaRegistradaDoPainel } from "./painel-de-vendas";

export const origens = ["meta", "google", "outras", "sem_origem"] as const;
export type Origem = (typeof origens)[number];

// Origem de um contato como ela era no instante `instante` (expressão SQL da data da entrada).
// O primeiro toque de anúncio é gravado depois (ad_captured_at); um toque posterior à entrada
// não pode reescrever a origem de um período já fechado. Tolerância de 5 min cobre o carimbo
// gravado no mesmo nascimento do contato (nascimento-do-lead.ts), atrasado só pelo processamento.
// Sem ad_captured_at (gravado antes do campo existir) vale como hoje.
// A comparação é por texto ISO em UTC (o carimbo é `toISOString()`), sem cast: um valor
// malformado não derruba o relatório, só deixa de contar como anúncio da entrada.
export const origemDoContatoSql = (instante: string) => {
  const limite = `to_char((${instante}) at time zone 'UTC' + interval '5 minutes', 'YYYY-MM-DD"T"HH24:MI:SS')`;
  const anuncioAteAEntrada = `(left(coalesce(source_metadata->>'ad_captured_at', ''), 19) <= ${limite})`;
  const plataforma = `(case when ${anuncioAteAEntrada} then source_metadata->>'ad_platform' end)`;
  return `case
  when ${plataforma} = 'meta_ads' then 'meta'
  when ${plataforma} = 'google_ads' then 'google'
  when nullif(trim(source_metadata->>'utm_source'), '') is not null
    or nullif(trim(${plataforma}), '') is not null then 'outras'
  else 'sem_origem'
end`;
};

// Leads por origem (app/app/analise/leads/page.tsx): parâmetros $1 org, $2 início, $3 fim,
// $4 filtro de origem ('todas' ou uma origem), $5 limite, $6 deslocamento.
export const sqlDeLeadsPorOrigem = `with contatos as (
        select id, created_at as criado_em,
          coalesce(nullif(display_name, ''), nullif(name, '')) as nome,
          ${origemDoContatoSql("created_at")} as origem,
          nullif(trim(source_metadata->>'utm_source'), '') as fonte,
          nullif(trim(source_metadata->>'utm_campaign'), '') as campanha,
          coalesce(nullif(source_metadata->>'ad_title', ''), nullif(source_metadata->>'utm_ad', ''),
            nullif(source_metadata->>'ad_id', '')) as anuncio,
          nullif(trim(source_metadata->>'utm_adset'), '') as conjunto
        from public.contacts
        where organization_id = $1 and created_at >= $2 and created_at < $3
          and kind = 'person' and contact_type = 'cliente' and not is_anonymized and is_merged_into is null
      ), totais as (
        select origem, count(*)::int as total from contatos group by origem
      ), pagina as (
        select * from contatos where $4 = 'todas' or origem = $4
        order by criado_em desc, id desc limit $5 offset $6
      )
      select coalesce((select jsonb_object_agg(origem, total) from totais), '{}') as totais,
        coalesce((select jsonb_agg(p order by criado_em desc, id desc) from pagina p), '[]') as leads`;

type LinhaDeConversas = {
  dia: string;
  origem: Origem;
  conversas: number;
  contatos: number;
  em_negociacao: number;
  convertidos: number;
};

export type LinhaDoPainel = LinhaDeConversas & { vendas: number; valor_centavos: number };

type Negocio = NegocioDoPainel & { id: string; origem: Origem; tem_venda_registrada: boolean };
type VendaRegistrada = VendaRegistradaDoPainel & { origem: Origem };

const conversasDoPeriodoSql = `
  select v.contact_id, v.created_at, ${origemDoContatoSql("v.created_at")} as origem
  from public.conversations v
  join public.contacts c on c.organization_id = v.organization_id and c.id = v.contact_id
  where v.organization_id = $1 and v.created_at >= $2 and v.created_at < $3
    and not v.is_group and not c.is_anonymized and c.is_merged_into is null`;

export function consultarConversasAnteriores(orgId: string, janela: JanelaDoRelatorio) {
  return query<{ origem: Origem; conversas: number }>(
    `select origem, count(*)::int as conversas from (${conversasDoPeriodoSql}) c group by origem`,
    [orgId, janela.from, janela.to],
  );
}

export type FunilDoPainel = {
  funis: { id: string; nome: string }[];
  selecionado: string | null;
  etapas: { id: string; nome: string; total: number }[];
};

// Os negócios dos contatos com conversa nova no período, na etapa em que estão AGORA, no funil
// que a organização configurou. Etapa arquivada e contato pessoal ficam fora, como no quadro;
// negócio não comercial fica fora, como nas métricas. Sem `funilId` válido, vale o funil padrão.
export async function consultarFunilDasConversas(
  orgId: string, janela: JanelaDoRelatorio, origem: Origem | "todas", funilId: string,
): Promise<FunilDoPainel> {
  const dados = await queryOne<FunilDoPainel>(
    `with contatos as (
      select distinct contact_id from (${conversasDoPeriodoSql}) c where $4 = 'todas' or c.origem = $4
    ), funis as (
      select id, name as nome, position, is_default from public.crm_pipelines
      where organization_id = $1 and not is_archived
    ), escolhido as (
      select id from funis order by (id::text = $5) desc, is_default desc, position, id limit 1
    ), totais as (
      select n.stage_id, count(*)::int as total
      from public.crm_leads n
      join contatos c on c.contact_id = n.contact_id
      join public.contacts k on k.organization_id = n.organization_id and k.id = n.contact_id
      where n.organization_id = $1 and n.pipeline_id = (select id from escolhido)
        and n.created_at < $3 and n.nao_comercial_em is null and not coalesce(k.is_personal, false)
      group by n.stage_id
    ), etapas as (
      select s.id, s.name as nome, s.position, coalesce(t.total, 0) as total
      from public.crm_stages s left join totais t on t.stage_id = s.id
      where s.organization_id = $1 and s.pipeline_id = (select id from escolhido) and not s.is_archived
    )
    select coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nome', nome) order by position, id) from funis), '[]') as funis,
      (select id from escolhido) as selecionado,
      coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nome', nome, 'total', total) order by position, id) from etapas), '[]') as etapas`,
    [orgId, janela.from, janela.to, origem, funilId],
  );
  if (!dados) throw new Error("A consulta do funil não retornou os agregados");
  return dados;
}

export async function consultarConversasEVendas(
  orgId: string, janela: JanelaDoRelatorio, origem: Origem | "todas", moedaDaOrganizacao: string,
) {
  const dados = await queryOne<{
    linhas: LinhaDeConversas[];
    negocios: Negocio[];
    registradas: VendaRegistrada[];
  }>(
    `with conversas as (
      select * from (${conversasDoPeriodoSql}) c where $7 = 'todas' or c.origem = $7
    ), contatos as (
      -- Uma linha por contato, na origem da primeira conversa dele no recorte: cada conversa pode
      -- ter a sua origem, e agrupar por ela somaria a mesma venda uma vez em cada uma.
      select distinct on (contact_id) contact_id, created_at as primeira_conversa, origem
      from conversas order by contact_id, created_at
    ), funil as (
      select c.contact_id, true as negociou,
        bool_or(n.status = 'won' and n.closed_at >= $2 and n.closed_at < $3) as converteu
      from contatos c
      join public.crm_leads n on n.organization_id = $1 and n.contact_id = c.contact_id
      where n.created_at < $3 and n.nao_comercial_em is null
      group by c.contact_id
    ), eventos as (
      select created_at as instante, origem, 1, 0, 0, 0 from conversas
      union all
      select c.primeira_conversa, c.origem, 0, 1,
        coalesce(f.negociou, false)::int, coalesce(f.converteu, false)::int
      from contatos c left join funil f using (contact_id)
    ), linhas as (
      select to_char(instante at time zone $4, 'YYYY-MM-DD') as dia, origem,
        sum(conversas)::int as conversas, sum(contatos)::int as contatos,
        sum(negociacao)::int as em_negociacao, sum(conversao)::int as convertidos
      from eventos as e(instante, origem, conversas, contatos, negociacao, conversao)
      group by 1, 2
    ), negocios as (
      select n.id, n.status, n.closed_at, n.value_cents::float8 as value_cents,
        n.currency, c.origem, exists (
          select 1 from public.vendas_registradas v where v.organization_id = $1 and v.lead_id = n.id
        ) as tem_venda_registrada
      from contatos c
      join public.crm_leads n on n.organization_id = $1 and n.contact_id = c.contact_id
      where n.status = 'won' and n.closed_at >= $2 and n.closed_at < $3
        and n.nao_comercial_em is null
    ), registradas as (
      select v.id, v.lead_id, c.contact_id, v.valor_cents::float8 as valor_cents, v.currency,
        to_char(v.data, 'YYYY-MM-DD') as data, v.tags, c.origem
      from public.vendas_registradas v
      left join public.crm_leads n on n.organization_id = v.organization_id and n.id = v.lead_id
      join contatos c on c.contact_id = coalesce(v.contact_id, n.contact_id)
      where v.organization_id = $1 and v.data >= $5::date and v.data <= $6::date
    )
    select coalesce((select jsonb_agg(l) from linhas l), '[]') as linhas,
      coalesce((select jsonb_agg(n) from negocios n), '[]') as negocios,
      coalesce((select jsonb_agg(v) from registradas v), '[]') as registradas`,
    [orgId, janela.from, janela.to, janela.tz, janela.de, janela.ate, origem],
  );
  if (!dados) throw new Error("A consulta do painel não retornou os agregados");

  const linhas = new Map<string, LinhaDoPainel>(dados.linhas.map((linha) => [
    `${linha.dia}:${linha.origem}`, { ...linha, vendas: 0, valor_centavos: 0 },
  ]));
  let semValor = 0;
  let outraMoeda = 0;
  for (const chave of origem === "todas" ? origens : [origem]) {
    const negocios = dados.negocios.filter((n) => n.origem === chave);
    const vendas = montarPainelDeVendas({
      janela,
      moedaDaOrganizacao,
      granularidadeDaSerie: "dia",
      negocios,
      vendasRegistradas: dados.registradas.filter((v) => v.origem === chave),
      negociosComVendaRegistrada: new Set(negocios.filter((n) => n.tem_venda_registrada).map((n) => n.id)),
    });
    semValor += vendas.vendas_sem_valor;
    outraMoeda += vendas.excluidos.outra_moeda;
    for (const ponto of vendas.serie) {
      if (!ponto.vendas) continue;
      const id = `${ponto.chave}:${chave}`;
      const linha = linhas.get(id) ?? {
        dia: ponto.chave, origem: chave, conversas: 0, contatos: 0, em_negociacao: 0, convertidos: 0,
      };
      linhas.set(id, { ...linha, vendas: ponto.vendas, valor_centavos: ponto.centavos });
    }
  }
  return {
    linhas: [...linhas.values()].sort((a, b) => a.dia.localeCompare(b.dia) || a.origem.localeCompare(b.origem)),
    semValor,
    outraMoeda,
  };
}
