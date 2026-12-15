/**
 * A LEITURA DO PAINEL COMERCIAL — o que sai do banco para as contas de `funil.ts`.
 *
 * Pool do servidor (sem RLS): a organização é o primeiro filtro de toda
 * consulta e vem SEMPRE da sessão. Do lead saem só colunas de funil e as
 * chaves de `custom_fields` que a aba Origem lê — nunca título, nome, telefone
 * ou o `custom_fields` inteiro.
 *
 * shortcut: lê todos os leads da organização a cada abertura (6 mil na Macro,
 * 12/12). Se uma organização com dezenas de milhares ligar o painel, trocar por
 * agregação no SQL.
 */
import type { Db } from "@/lib/db";

import {
  type AtribuicaoDoLog,
  CAMPOS_DE_ORIGEM,
  type Base,
  type EntradaDeEtapa,
  type EtapaDoPainel,
  type FunilDoPainel,
  type JanelaDoPainel,
  type LeadDoPainel,
} from "./funil";
import { ATIVIDADE_DA_ROLETA, CAMPO_CORRETOR_NOME } from "./roleta-servidor";

const iso = (coluna: string) => `to_char(${coluna} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/** A parte da base que NÃO depende do período: leads, etapas e funis. */
export type BaseFixa = Pick<Base, "leads" | "etapas" | "funis">;
/** A parte da base que depende do período: entradas em etapa e o log da roleta até o fim. */
export type BaseDaJanela = Pick<Base, "entradas" | "atribuicoes">;

/**
 * A base inteira, como sempre foi. Dividida em duas metades para o cache do
 * painel (`leituras-do-painel.ts`) guardar os leads UMA vez por organização,
 * e não uma cópia por período pedido.
 */
export async function lerBase(db: Db, organizationId: string, janela: JanelaDoPainel): Promise<Base> {
  const [fixa, daJanela] = await Promise.all([lerBaseFixa(db, organizationId), lerBaseDaJanela(db, organizationId, janela)]);
  return { ...fixa, ...daJanela };
}

export async function lerBaseFixa(db: Db, organizationId: string): Promise<BaseFixa> {
  const chaves = [...CAMPOS_DE_ORIGEM, CAMPO_CORRETOR_NOME];
  const [leads, etapas, funis] = await Promise.all([
    db.query<LeadDoPainel>(
      `select id::text as id, pipeline_id::text as pipeline_id, stage_id::text as stage_id, status,
              coalesce(tags, '{}') as tags, source, lost_reason, lost_from_stage_id::text as lost_from_stage_id,
              ${iso("created_at")} as created_at, ${iso("closed_at")} as closed_at,
              ${iso("stage_changed_at")} as stage_changed_at,
              (select coalesce(jsonb_object_agg(k, custom_fields->>k), '{}'::jsonb)
                 from unnest($2::text[]) as k
                where custom_fields ? k) as campos
         from public.crm_leads
        where organization_id = $1`,
      [organizationId, chaves],
    ),
    db.query<EtapaDoPainel>(
      `select id::text as id, pipeline_id::text as pipeline_id, name as nome, position as posicao, is_won, is_lost
         from public.crm_stages
        where organization_id = $1 and not is_archived`,
      [organizationId],
    ),
    db.query<FunilDoPainel>(
      `select id::text as id, name as nome, position as posicao
         from public.crm_pipelines
        where organization_id = $1 and not is_archived`,
      [organizationId],
    ),
  ]);
  return { leads, etapas, funis };
}

export async function lerBaseDaJanela(db: Db, organizationId: string, janela: JanelaDoPainel): Promise<BaseDaJanela> {
  const [mudancas, nascimentos, atribuicoes] = await Promise.all([
    db.query<EntradaDeEtapa>(
      `select lead_id::text as lead_id,
              coalesce(payload->>'to_stage_id', payload->>'para') as stage_id,
              ${iso("performed_at")} as em,
              performed_by_user_id::text as por
         from public.crm_lead_activities
        where organization_id = $1 and type = 'stage_changed'
          and performed_at >= $2::timestamptz and performed_at < $3::timestamptz
          and coalesce(payload->>'to_stage_id', payload->>'para') is not null`,
      [organizationId, janela.inicio.toISOString(), janela.fim.toISOString()],
    ),
    // O nascimento também é entrada: o lead criado no período entra na etapa
    // INICIAL dele — a de origem da primeira mudança de etapa, ou a atual se
    // nunca mudou. Pela própria linha do lead (e não pela atividade
    // `lead_created`, que nem todo caminho de criação emite e que não traz a etapa).
    db.query<EntradaDeEtapa>(
      `select l.id::text as lead_id,
              coalesce(
                (select coalesce(a.payload->>'from_stage_id', a.payload->>'de')
                   from public.crm_lead_activities a
                  where a.organization_id = l.organization_id and a.lead_id = l.id and a.type = 'stage_changed'
                  order by a.performed_at
                  limit 1),
                l.stage_id::text) as stage_id,
              ${iso("l.created_at")} as em,
              null::text as por
         from public.crm_leads l
        where l.organization_id = $1
          and l.created_at >= $2::timestamptz and l.created_at < $3::timestamptz`,
      [organizationId, janela.inicio.toISOString(), janela.fim.toISOString()],
    ),
    // O log da roleta até o fim da janela: o ranking credita cada visita ao
    // corretor vigente NA DATA dela. Só o nome gravado na linha, nada do lead.
    db.query<AtribuicaoDoLog>(
      `select lead_id::text as lead_id, ${iso("performed_at")} as em, payload->>'corretor_nome' as corretor
         from public.crm_lead_activities
        where organization_id = $1 and type = $2 and performed_at < $3::timestamptz`,
      [organizationId, ATIVIDADE_DA_ROLETA, janela.fim.toISOString()],
    ),
  ]);
  return { entradas: [...mudancas, ...nascimentos.filter((n) => n.stage_id)], atribuicoes };
}

/**
 * Nomes dos usuários (quem moveu o lead), pela função do baseline. Sem nome
 * cadastrado, a tela logada mostra o e-mail; o link público (`semEmail`) não
 * mostra e-mail de ninguém — a pessoa fica sem entrada e a tela põe "—".
 */
export async function nomesDeUsuarios(
  db: Db,
  organizationId: string,
  ids: string[],
  opcoes: { semEmail?: boolean } = {},
): Promise<Map<string, string>> {
  const nomes = new Map<string, string>();
  if (!ids.length) return nomes;
  const rows = await db.query<{ user_id: string; nome: string | null }>(
    `select user_id::text as user_id,
            case when $3::boolean then nullif(trim(full_name), '')
                 else coalesce(nullif(trim(full_name), ''), email) end as nome
       from public.fn_nomes_dos_membros($1, $2::uuid[])`,
    [organizationId, ids, opcoes.semEmail === true],
  );
  for (const r of rows) if (r.nome) nomes.set(r.user_id, r.nome);
  return nomes;
}
