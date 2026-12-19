-- 9765 — o pessoal decide no banco: campo calculado por tabela (issue #6473)
-- manifest: **Visibilidade de contato pessoal sem teto de quantidade (#6473).** Substitui a lista finita de ids (`.limit(500)` + corte de bytes da URL ~135) por campos calculados PostgREST no molde da 0323: `contato_pessoal(conversations/crm_leads/voice_calls)` boolean (coalesce false, linha sem contato visível em leads/calls) e `contato_dono_pessoal(conversations)` uuid para a aba Pessoal; revoke public/anon, grant authenticated/service_role. O corte passa a `.eq("contato_pessoal", false)` / `.eq("contato_dono_pessoal", ator)`, sem lista na URL e sem limite. Gates: `tests/invariants/contato-pessoal-campo-calculado.test.ts` e os testes de rota/contagens.
--
-- ═══ O QUE ISTO DESTRAVA ═══
--
-- A visibilidade do contato pessoal era traduzida numa lista finita de ids
-- (`.limit(500)` + corte por bytes da URL ~135 ids) passada como
-- `contact_id not.in.(...)`. Acima do teto, o resto dos pessoais ficava de
-- fora da exclusão e vazava nome, horário e prévia da última mensagem nas
-- abas de trabalho — justamente nas organizações que mais crescem. A lista
-- também era não-determinística sem ORDER BY, então o mesmo contato ora
-- aparecia, ora sumia.
--
-- Aqui a regra passa a ser um CAMPO CALCULADO do PostgREST, no mesmo molde de
-- `tags_do_contato` (migration 0323): a função correlaciona `contacts` pela
-- FK e devolve o flag / o dono, sem lista de ids viajando na URL. O corte
-- então é `.eq("contato_pessoal", false)` (linha sem contato vira `false` e
-- continua aparecendo) e a aba Pessoal é
-- `.eq("contato_pessoal", true).eq("contato_dono_pessoal", ator)`.
--
-- ═══ CONTRATO APROVADO (niluzz, #6473) ═══
--
-- Três funções booleanas, uma por tabela (`conversations`, `crm_leads`,
-- `voice_calls`), e a função de dono só para `conversations` (a aba Pessoal).
-- A regra é literalmente "ninguém vê o pessoal de outra pessoa", admin e
-- gerente incluídos; não existe tela administrativa "todos os pessoais" a
-- preservar. Dono nulo (`is_personal = true` sem `personal_owner_user_id`,
-- legado) nunca casa com nenhum ator: o predicado de dono é `= id` e NULL
-- não casa.
--
-- ═══ SEGURANÇA ═══
--
-- SECURITY DEFINER (diferente da 0323, que é invoker): o flag de pessoal é uma
-- fronteira de privacidade. Se a função fosse invoker e o chamador tivesse
-- escopo estrito de contatos (`fn_contact_scope` sem `org_wide_read`), a RLS de
-- `contacts` poderia ocultar o contato de outra pessoa e o `coalesce` voltaria
-- `false` — um fail-open que deixaria o pessoal alheio passar no filtro. Com
-- definer o flag é calculado de forma fiel para qualquer client (admin/service
-- role OU usuário autenticado); a função só devolve um booleano/uuid escalar
-- amarrado à FK da própria linha, sem expor dados do contato.
--
-- Definer que recebe a organização pela linha confere quem pergunta (regra da
-- 0149, a mesma de `fn_contact_visivel_por_dono`). A resposta verdadeira vai a
-- quem não fala como usuário — lista BRANCA de papéis: `service_role` e `none`
-- (psql, migration, pg_cron, worker com conexão direta; o PostgREST sempre faz
-- SET ROLE, então nunca chega como `none`) —, a membro ativo da organização da
-- linha e a platform admin (suporte incluído); e só quando a linha recebida
-- EXISTE na tabela com o mesmo id, organização e contato (uma linha montada à
-- mão no /rpc não serve). Para qualquer outro caso a função falha FECHADO:
-- `contato_pessoal` diz `true` (esconde) e `contato_dono_pessoal` diz `null`. A busca no contato também
-- amarra `k.organization_id` à organização da linha. A conferência é um
-- `exists` no índice único de `user_organizations (user_id, organization_id)`:
-- `fn_user_org_ids()` por linha custou 70× mais na medição (120 mil conversas).
-- `set search_path = public` fecha o caminho de search-path. As duas origens de EXECUTE são revogadas
-- (`public` da criação e `anon`), e só `authenticated`/`service_role` recebem.
--
-- Idempotente: `create or replace` + revoke/grant repetíveis. Não cria índice:
-- a correlação é pela PK `contacts.id`, e o índice parcial
-- `idx_contacts_org_personal ... where is_personal` já existe desde a 0563.

create or replace function public.contato_pessoal(c public.conversations)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select case
    when exists (select 1 from public.conversations x
                  where x.id = c.id and x.organization_id = c.organization_id
                    and x.contact_id is not distinct from c.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = c.organization_id
                    and u.revoked_at is null)
      or public.fn_is_platform_admin())
    then coalesce((select k.is_personal from public.contacts k
                    where k.id = c.contact_id and k.organization_id = c.organization_id), false)
    else true
  end
$$;

comment on function public.contato_pessoal(public.conversations) is
  'Campo calculado do PostgREST: o contato da conversa é pessoal? Linha sem contato vira false (continua aparecendo). Permite esconder pessoal sem lista de ids na URL (issue #6473, migration 9765).';

revoke execute on function public.contato_pessoal(public.conversations) from public, anon;
grant  execute on function public.contato_pessoal(public.conversations) to authenticated, service_role;

create or replace function public.contato_dono_pessoal(c public.conversations)
  returns uuid
  language sql
  security definer
  stable
  set search_path = public
as $$
  select case
    when exists (select 1 from public.conversations x
                  where x.id = c.id and x.organization_id = c.organization_id
                    and x.contact_id is not distinct from c.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = c.organization_id
                    and u.revoked_at is null)
      or public.fn_is_platform_admin())
    then (select k.personal_owner_user_id from public.contacts k
           where k.id = c.contact_id and k.organization_id = c.organization_id and k.is_personal)
  end
$$;

comment on function public.contato_dono_pessoal(public.conversations) is
  'Campo calculado do PostgREST: dono do contato pessoal da conversa (NULL se não é pessoal, não tem contato ou dono nulo). A aba Pessoal filtra por igualdade ao ator; NULL nunca casa (issue #6473, migration 9765).';

revoke execute on function public.contato_dono_pessoal(public.conversations) from public, anon;
grant  execute on function public.contato_dono_pessoal(public.conversations) to authenticated, service_role;

create or replace function public.contato_pessoal(l public.crm_leads)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select case
    when exists (select 1 from public.crm_leads x
                  where x.id = l.id and x.organization_id = l.organization_id
                    and x.contact_id is not distinct from l.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = l.organization_id
                    and u.revoked_at is null)
      or public.fn_is_platform_admin())
    then coalesce((select k.is_personal from public.contacts k
                    where k.id = l.contact_id and k.organization_id = l.organization_id), false)
    else true
  end
$$;

comment on function public.contato_pessoal(public.crm_leads) is
  'Campo calculado do PostgREST: o contato do negócio é pessoal? Negócio sem contato vira false (continua aparecendo). Mesmo corte das conversas (issue #6473, migration 9765).';

revoke execute on function public.contato_pessoal(public.crm_leads) from public, anon;
grant  execute on function public.contato_pessoal(public.crm_leads) to authenticated, service_role;

create or replace function public.contato_pessoal(v public.voice_calls)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select case
    when exists (select 1 from public.voice_calls x
                  where x.id = v.id and x.organization_id = v.organization_id
                    and x.contact_id is not distinct from v.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = v.organization_id
                    and u.revoked_at is null)
      or public.fn_is_platform_admin())
    then coalesce((select k.is_personal from public.contacts k
                    where k.id = v.contact_id and k.organization_id = v.organization_id), false)
    else true
  end
$$;

comment on function public.contato_pessoal(public.voice_calls) is
  'Campo calculado do PostgREST: o contato da chamada é pessoal? Chamada sem contato vira false (continua aparecendo). Mesmo corte das conversas (issue #6473, migration 9765).';

revoke execute on function public.contato_pessoal(public.voice_calls) from public, anon;
grant  execute on function public.contato_pessoal(public.voice_calls) to authenticated, service_role;

notify pgrst, 'reload schema';

-- ═══ `fn_inbox_contagens` decide pessoal no banco (remove p_pessoais /
-- p_pessoais_visiveis; issue #6473) ═══
-- A 9672 recebeu as listas de ids do TypeScript, capadas por limit/URL. Agora
-- usa os campos calculados acima a partir de p_usuario. A aridade muda (16 -> 14
-- params), então derruba a assinatura antiga antes de criar a nova.
--
-- Cada campo calculado é chamado UMA vez por linha, no `base`: o pessoal de
-- outra pessoa entra no `base` mas não conta em aba nenhuma — `pessoal_excluida`
-- o tira das abas de trabalho e `pessoal_proprio` só casa com o dono. Filtrá-lo
-- também no `where` chamaria as duas funções de novo para cada linha, e cada
-- chamada confere quem pergunta (ver o cabeçalho): medido em 120 mil conversas,
-- as chamadas repetidas eram a maior parte do custo da contagem.
drop function if exists public.fn_inbox_contagens(
  uuid, uuid, uuid, uuid, boolean, uuid, uuid[], text[], boolean, text[], text[],
  uuid[], uuid[], uuid[], uuid[], integer
);

create or replace function public.fn_inbox_contagens(
  p_org uuid,
  p_canal uuid default null,
  p_setor uuid default null,
  p_atendente uuid default null,
  p_so_nao_lidas boolean default false,
  p_usuario uuid default null,
  p_participadas uuid[] default '{}',
  p_comandos text[] default '{}',
  p_prefiltro boolean default true,
  p_encerrados text[] default '{closed,archived,resolved}',
  p_terminais text[] default '{closed,archived}',
  p_desativados uuid[] default '{}',
  p_setores uuid[] default '{}',
  p_teto integer default 100
) returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
with base as materialized (
  select
    c.status,
    c.assigned_to_user_id,
    c.sector_id,
    coalesce(public.contato_dono_pessoal(c) = p_usuario, false) as pessoal_proprio,
    coalesce(public.contato_pessoal(c), false) as pessoal_excluida,
    (not p_prefiltro
      or (c.assigned_to_user_id is null and not (c.status = any(p_encerrados)))) as pref_ok,
    (p_atendente is null or c.assigned_to_user_id = p_atendente) as do_atendente,
    (p_setor is null or c.sector_id = p_setor) as do_setor,
    case
      when (not p_prefiltro
            or (c.assigned_to_user_id is null and not (c.status = any(p_encerrados))))
        then public.comando_da_conversa(c)
    end as comando,
    (p_usuario is not null and c.assigned_to_user_id = p_usuario)
      or c.id = any(p_participadas) as minha
  from public.conversations c
  where c.organization_id = p_org
    and (p_canal is null or c.channel_session_id = p_canal)
    and (not p_so_nao_lidas or c.unread_count_for_assignee > 0)
    and (coalesce(array_length(p_desativados, 1), 0) = 0
         or not (c.channel_session_id = any(p_desativados)))
), agregado as (
  select
    grouping(b.sector_id) = 1 as total,
    b.sector_id,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente and b.pref_ok
                       and b.comando = any(p_comandos)) as n_fila,
    count(*) filter (where not b.pessoal_excluida and b.do_atendente and b.pref_ok
                       and b.comando = any(p_comandos)) as n_fila_mapa,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente and b.pref_ok
                       and b.comando = 'automatico') as n_automatico,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.minha
                       and not (b.status = any(p_terminais))) as n_mine,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente
                       and b.status <> 'archived') as n_all,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente
                       and b.status = 'closed') as n_closed,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente
                       and b.status = 'archived') as n_archived,
    count(*) filter (where b.pessoal_proprio and b.do_setor and b.do_atendente) as n_pessoal
  from base b
  group by grouping sets ((), (b.sector_id))
), totais as (
  select
    coalesce(max(n_fila) filter (where total), 0) as n_fila,
    coalesce(max(n_automatico) filter (where total), 0) as n_automatico,
    coalesce(max(n_mine) filter (where total), 0) as n_mine,
    coalesce(max(n_all) filter (where total), 0) as n_all,
    coalesce(max(n_closed) filter (where total), 0) as n_closed,
    coalesce(max(n_archived) filter (where total), 0) as n_archived,
    coalesce(max(n_pessoal) filter (where total), 0) as n_pessoal,
    coalesce(jsonb_object_agg(sector_id, n_fila_mapa)
               filter (where not total and sector_id is not null), '{}'::jsonb) as mapa
  from agregado
)
select jsonb_build_object(
  'fila', t.n_fila,
  'automatico', t.n_automatico,
  'mine', t.n_mine,
  'all', t.n_all,
  'closed', least(t.n_closed, greatest(p_teto - 1, 0)),
  'closed_truncada', t.n_closed >= p_teto,
  'archived', least(t.n_archived, greatest(p_teto - 1, 0)),
  'archived_truncada', t.n_archived >= p_teto,
  'pessoal', t.n_pessoal,
  'por_fila', coalesce(pf.por_fila, '{}'::jsonb)
)
from totais t
cross join lateral (
  select jsonb_object_agg(s, coalesce((t.mapa ->> s::text)::int, 0)) as por_fila
  from unnest(p_setores) as s
) pf;
$$;

comment on function public.fn_inbox_contagens(
  uuid, uuid, uuid, uuid, boolean, uuid, uuid[], text[], boolean, text[], text[],
  uuid[], uuid[], integer
) is
  'Contagens das abas do Inbox numa varredura so (#4325). Pessoal decidido no banco via contato_pessoal/contato_dono_pessoal (9765) a partir de p_usuario; sem listas de ids.';

revoke execute on function public.fn_inbox_contagens(
  uuid, uuid, uuid, uuid, boolean, uuid, uuid[], text[], boolean, text[], text[],
  uuid[], uuid[], integer
) from public, anon;
grant execute on function public.fn_inbox_contagens(
  uuid, uuid, uuid, uuid, boolean, uuid, uuid[], text[], boolean, text[], text[],
  uuid[], uuid[], integer
) to authenticated, service_role;

notify pgrst, 'reload schema';
