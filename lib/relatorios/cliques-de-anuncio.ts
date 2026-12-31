/**
 * "Entradas por anúncio" (#6424, fatia 1): os cliques de anúncio que viraram
 * conversa no período — não pela criação do contato. A Meta entra pela data do
 * clique (`captured_at`); o Google, pela data do consumo (`matched_at`).
 *
 * ## Por que esta leitura é neutra
 *
 * O relatório não conhece transporte nem plataforma: ele pergunta à função
 * "cliques de anúncio do período" e recebe linhas com as MESMAS chaves de
 * origem que o resto de `lib/relatorios/` já usa (`meta`, `google`, `outras`).
 * As tabelas de clique são fonte de dado, não vocabulário de tela.
 *
 * ## Onde o dado mora, e por que os dois eixos entram juntos
 *
 * - O clique CTWA da Meta tem livro próprio (`meta_ctwa_click_dispatches`,
 *   migration 0805): uma linha por clique que gerou a primeira mensagem, com
 *   `captured_at` e o contato — inclusive contato que já existia.
 * - O clique do Google (`google_ads_click_refs`, migration 0306) nasce na
 *   landing page (`created_at`) e só conta quando consumido por uma mensagem
 *   (`matched_at` preenchido, `contact_id` preenchido). O PERÍODO é o do
 *   consumo (`matched_at`): um clique de novembro que só vira conversa em
 *   dezembro entra em dezembro, e um mês fechado não cresce depois. A coluna
 *   continua mostrando a data do clique (`created_at`).
 * - Canal que não entrega o identificador do clique (conexão por QR sem o
 *   identificador CTWA)
 *   cai no caminho de reserva: mensagem recebida que traz dado de anúncio em
 *   `metadata.anuncio`, contada UMA por conversa por dia. O que já entrou como
 *   clique rastreado na mesma conversa/dia fica de fora, para não contar duas
 *   vezes a mesma entrada. Nesse caminho a origem é a do nascimento do contato
 *   SÓ quando o contato nasceu nesta conversa (o carimbo de primeiro toque é do
 *   mesmo evento). Quando o contato já existia, a origem do nascimento não diz
 *   nada sobre o anúncio que o trouxe de volta: `metadata.anuncio` não guarda a
 *   plataforma, então a reentrada entra em «Outras origens» em vez de herdar a
 *   origem antiga da ficha.
 *
 * ## Contato novo e contato antigo contam igual
 *
 * A regra de "Leads por origem" / "Contatos novos" (#5627) — só contatos
 * CRIADOS no período — fica intacta. Aqui todo clique que virou conversa soma
 * no total; a linha só ganha o selo `ja_era_contato` quando o contato já
 * existia antes do clique. A tolerância de 5 minutos é a mesma de
 * `origemDoContatoSql`: cobre o contato criado no mesmo atendimento do clique
 * (o upsert do contato acontece milissegundos antes do gatilho da mensagem).
 *
 * ## LGPD vence a imutabilidade
 *
 * A anonimização apaga os cliques CTWA do contato
 * (`trg_contacts_anonimizado_apaga_cliques_ctwa`, migration 0806), e a leitura
 * ainda exclui contato anonimizado/mergeado — por isso um mês fechado pode
 * DIMINUIR. É o comportamento certo.
 */
import { queryOne } from "@/lib/db";
import { origemDoContatoSql, type Origem } from "./conversas-e-vendas";
import type { JanelaDoRelatorio } from "./janela";

export type OrigemDeClique = Exclude<Origem, "sem_origem">;

/**
 * Teto de linhas devolvidas para a tabela. Os totais por origem continuam
 * inteiros; a tela diz quantas linhas está mostrando do total do filtro.
 */
export const TETO_DE_ENTRADAS = 100;

export interface LinhaDeCliqueDeAnuncio {
  chave: string;
  contato_id: string;
  nome: string | null;
  origem: OrigemDeClique;
  clique_em: string;
  ja_era_contato: boolean;
  anuncio: string | null;
  campanha: string | null;
  conjunto: string | null;
}

export interface CliquesDeAnuncioDoPeriodo {
  linhas: LinhaDeCliqueDeAnuncio[];
  totais: Record<OrigemDeClique, number>;
}

const tabelaDeCliquesSql = `with cliques_meta as (
  select 'meta:' || d.id::text as chave,
    d.contact_id as contato_id,
    coalesce(nullif(c.display_name, ''), nullif(c.name, '')) as nome,
    'meta'::text as origem,
    d.captured_at as clique_em,
    (c.created_at < d.captured_at - interval '5 minutes') as ja_era_contato,
    coalesce(
      nullif(trim(m.metadata->'anuncio'->>'titulo'), ''),
      nullif(trim(m.metadata->'anuncio'->>'ad_id'), '')
    ) as anuncio,
    null::text as campanha,
    null::text as conjunto
  from public.meta_ctwa_click_dispatches d
  join public.contacts c
    on c.organization_id = d.organization_id and c.id = d.contact_id
  left join public.messages m
    on m.organization_id = d.organization_id and m.id = d.first_message_id
  where d.organization_id = $1
    and d.captured_at >= $2 and d.captured_at < $3
    and not c.is_anonymized and not coalesce(c.is_personal, false) and c.is_merged_into is null
), cliques_google as (
  select 'google:' || g.id::text as chave,
    g.contact_id as contato_id,
    coalesce(nullif(c.display_name, ''), nullif(c.name, '')) as nome,
    'google'::text as origem,
    g.created_at as clique_em,
    (c.created_at < g.created_at - interval '5 minutes') as ja_era_contato,
    coalesce(
      nullif(trim(g.query_raw->>'utm_ad'), ''),
      nullif(trim(g.query_raw->>'google_ad_id'), '')
    ) as anuncio,
    nullif(trim(g.query_raw->>'utm_campaign'), '') as campanha,
    nullif(trim(g.query_raw->>'utm_adset'), '') as conjunto
  from public.google_ads_click_refs g
  join public.contacts c
    on c.organization_id = g.organization_id and c.id = g.contact_id
  where g.organization_id = $1
    and g.matched_at is not null
    and g.matched_at >= $2 and g.matched_at < $3
    and not c.is_anonymized and not coalesce(c.is_personal, false) and c.is_merged_into is null
), reserva_bruta as (
  select m.id,
    m.conversation_id,
    m.contact_id,
    coalesce(nullif(c.display_name, ''), nullif(c.name, '')) as nome,
    ${origemDoContatoSql("c.created_at")} as origem_do_contato,
    m.created_at as clique_em,
    (c.created_at < m.created_at - interval '5 minutes') as ja_era_contato,
    coalesce(
      nullif(trim(m.metadata->'anuncio'->>'titulo'), ''),
      nullif(trim(m.metadata->'anuncio'->>'ad_id'), '')
    ) as anuncio,
    to_char(m.created_at at time zone $4, 'YYYY-MM-DD') as dia
  from public.messages m
  join public.conversations v
    on v.organization_id = m.organization_id and v.id = m.conversation_id
  join public.contacts c
    on c.organization_id = m.organization_id and c.id = m.contact_id
  where m.organization_id = $1
    and m.direction = 'inbound'
    and m.created_at >= $2 and m.created_at < $3
    and jsonb_typeof(m.metadata->'anuncio') = 'object'
    and not v.is_group
    and not c.is_anonymized and not coalesce(c.is_personal, false) and c.is_merged_into is null
    and not exists (
      select 1 from public.meta_ctwa_click_dispatches d
      where d.organization_id = m.organization_id and d.first_message_id = m.id
    )
    and not exists (
      select 1
      from public.meta_ctwa_click_dispatches d
      join public.messages dm
        on dm.organization_id = d.organization_id and dm.id = d.first_message_id
      where d.organization_id = m.organization_id
        and dm.conversation_id = m.conversation_id
        and to_char(d.captured_at at time zone $4, 'YYYY-MM-DD')
          = to_char(m.created_at at time zone $4, 'YYYY-MM-DD')
    )
), reserva as (
  select distinct on (conversation_id, dia)
    'mensagem:' || id::text as chave,
    contact_id as contato_id,
    nome,
    case when ja_era_contato then 'outras'
      when origem_do_contato = 'sem_origem' then 'outras'
      else origem_do_contato end as origem,
    clique_em,
    ja_era_contato,
    anuncio,
    null::text as campanha,
    null::text as conjunto
  from reserva_bruta
  order by conversation_id, dia, clique_em, id
), entradas as (
  select chave, contato_id, nome, origem, clique_em, ja_era_contato, anuncio, campanha, conjunto
  from cliques_meta
  union all
  select chave, contato_id, nome, origem, clique_em, ja_era_contato, anuncio, campanha, conjunto
  from cliques_google
  union all
  select chave, contato_id, nome, origem, clique_em, ja_era_contato, anuncio, campanha, conjunto
  from reserva
)
select
  coalesce((
    select jsonb_agg(jsonb_build_object(
      'chave', chave,
      'contato_id', contato_id,
      'nome', nome,
      'origem', origem,
      'clique_em', clique_em,
      'ja_era_contato', ja_era_contato,
      'anuncio', anuncio,
      'campanha', campanha,
      'conjunto', conjunto
    ) order by clique_em desc, chave)
    from (
      select * from entradas
      where $5 = 'todas' or origem = $5
      order by clique_em desc, chave
      limit $6
    ) limitadas
  ), '[]'::jsonb) as linhas,
  coalesce((
    select jsonb_object_agg(origem, total)
    from (select origem, count(*)::int as total from entradas group by origem) t
  ), '{}'::jsonb) as totais`;

/**
 * Cliques de anúncio que viraram conversa na janela.
 * Parâmetros: $1 organização, $2 início ISO, $3 fim ISO (semiaberto), $4 fuso
 * da organização (para o dia civil do caminho de reserva), $5 filtro de origem
 * (`todas` ou uma origem; só afeta as linhas, não os totais), $6 teto de linhas.
 */
export async function consultarCliquesDeAnuncioDoPeriodo(
  orgId: string,
  janela: JanelaDoRelatorio,
  origem: Origem | "todas" = "todas",
  teto: number = TETO_DE_ENTRADAS,
): Promise<CliquesDeAnuncioDoPeriodo> {
  const dados = await queryOne<{
    linhas: LinhaDeCliqueDeAnuncio[];
    totais: Partial<Record<OrigemDeClique, number>>;
  }>(tabelaDeCliquesSql, [orgId, janela.from, janela.to, janela.tz, origem, teto]);
  if (!dados) throw new Error("A consulta de entradas por anúncio não retornou os agregados");
  return {
    linhas: dados.linhas,
    totais: {
      meta: dados.totais.meta ?? 0,
      google: dados.totais.google ?? 0,
      outras: dados.totais.outras ?? 0,
    },
  };
}
