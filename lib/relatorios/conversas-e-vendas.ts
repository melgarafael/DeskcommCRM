import { query } from "@/lib/db";
import { inicioDoDia, proximoDia } from "@/lib/relatorios/janela";

export const origens = ["meta", "google", "outras", "sem_origem"] as const;
export type Origem = (typeof origens)[number];

export type LinhaDoPainel = {
  dia: string;
  origem: Origem;
  conversas: number;
  contatos: number;
  em_negociacao: number;
  convertidos: number;
  vendas: number;
  valor_brl: number;
  vendas_sem_valor_brl: number;
};

// Mesmo grupo de contatos no funil inteiro. As vendas contam negócios, não pessoas.
export function consultarConversasEVendas(orgId: string, de: string, ate: string, fuso: string) {
  return query<LinhaDoPainel>(
    `with conversas as (
      select v.contact_id, v.created_at,
        case
          when c.source_metadata->>'ad_platform' = 'meta_ads' then 'meta'
          when c.source_metadata->>'ad_platform' = 'google_ads' then 'google'
          when nullif(trim(c.source_metadata->>'utm_source'), '') is not null
            or nullif(trim(c.source_metadata->>'ad_platform'), '') is not null then 'outras'
          else 'sem_origem'
        end as origem
      from public.conversations v
      join public.contacts c on c.organization_id = v.organization_id and c.id = v.contact_id
      where v.organization_id = $1 and v.created_at >= $2 and v.created_at < $3
        and not v.is_group and not c.is_anonymized and c.is_merged_into is null
    ), contatos as (
      select contact_id, min(created_at) as primeiro_dia, min(origem) as origem
      from conversas group by contact_id
    ), negocios as (
      select n.contact_id, n.status, n.closed_at, n.currency, n.value_cents,
        n.status = 'won' and n.closed_at >= $2 and n.closed_at < $3 as ganhou
      from public.crm_leads n
      join contatos c on c.contact_id = n.contact_id
      where n.organization_id = $1 and n.created_at < $3
    ), funil as (
      select contact_id, bool_or(true) as negociou, bool_or(ganhou) as converteu
      from negocios group by contact_id
    ), eventos as (
      select created_at as instante, origem, 1, 0, 0, 0, 0, 0::bigint, 0 from conversas
      union all
      select c.primeiro_dia, c.origem, 0, 1, coalesce(f.negociou, false)::int,
        coalesce(f.converteu, false)::int, 0, 0::bigint, 0
      from contatos c left join funil f using (contact_id)
      union all
      select n.closed_at, c.origem, 0, 0, 0, 0, 1,
        case when n.currency = 'BRL' then coalesce(n.value_cents, 0) else 0 end,
        case when n.currency = 'BRL' and n.value_cents is not null then 0 else 1 end
      from negocios n join contatos c using (contact_id) where n.ganhou
    )
    select to_char(instante at time zone $4, 'YYYY-MM-DD') as dia, origem,
      sum(conversas)::int as conversas, sum(contatos)::int as contatos,
      sum(negociacao)::int as em_negociacao, sum(conversao)::int as convertidos,
      sum(vendas)::int as vendas, sum(valor)::float8 as valor_brl,
      sum(sem_valor)::int as vendas_sem_valor_brl
    from eventos as e(instante, origem, conversas, contatos, negociacao, conversao, vendas, valor, sem_valor)
    group by 1, 2 order by 1, 2`,
    [orgId, inicioDoDia(de, fuso), inicioDoDia(proximoDia(ate), fuso), fuso],
  );
}
