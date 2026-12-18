-- manifest: **Depois de desconectar e reconectar a mesma conta Google, a agenda principal volta a ser o destino dos compromissos novos — e o caso de outra conta conectada enquanto a antiga segue como linha `disconnected` também resolve (#6248).** O destino padrão de `fn_google_catalog` nascia só quando `fresh` era verdadeiro, e o `fresh` antigo exigia três coisas ao mesmo tempo: exatamente UMA linha em `calendar_connections` do usuário (a linha `disconnected` continuava contando), `calendar_selection_revision = 0` (o desconectar não zerava e o callback reaproveitava a linha pelo upsert) e nenhum `is_destination` existente. Quem desconectava e reconectava a mesma conta, ou trocava de conta com a antiga desconectada, ficava sem destino e o claim gravava `Escolha uma agenda de destino nas configurações.`. O `fresh` passa a olhar o que de fato importa: não existe **agenda de destino viva** do usuário (linha `is_destination` disponível, gravável e de conexão que não foi desconectada — uma conexão em recuo passageiro, como `rate_limited`, mantém a escolha). Sem destino vivo, o catálogo limpa destinos mortos do usuário e marca o calendário primário da conexão atual como destino; com destino vivo, preserva a escolha existente. A revisão continua sendo conferida contra `p_revision` e incrementada ao final, e o desconectar segue sem precisar zerar contador — a escolha do destino não depende mais de condições de `fresh` (contagem de conexões nem revisão zero). Espelho idempotente no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon. Gate: `tests/unit/agenda-google-destino-apos-reconectar.test.ts`. Refs #6248.
--
-- O DEFEITO, MEDIDO NA MAIN @ 922e93a96f
--
-- 1. `desconectar/route.ts:129-139` apagava os calendários da conexão e marcava a
--    linha como `status = 'disconnected'`, mas mantinha `calendar_selection_revision`
--    como estava (ex.: 2). O `callback/route.ts:362-384` faz upsert pelo
--    `onConflict (organization_id,user_id,provider,account_email)` e reaproveita a
--    mesma linha, com a revisão antiga.
-- 2. `fn_google_catalog` calculava
--
--      fresh := (select count(*) from calendar_connections ...)=1
--               and conn.calendar_selection_revision=0
--               and not exists (... k.is_destination);
--
--    e só o `if fresh` marcava `is_destination = true` na agenda primária.
--    Reconectando a mesma conta, a revisão era > 0 e o `count` continuava 1;
--    conectando outra conta enquanto a desconectada seguia na tabela, o `count`
--    virava 2. Nos dois casos `fresh` era falso, nenhuma agenda ficava como
--    destino e os compromissos novos caíam em
--    `google_sync_error = 'Escolha uma agenda de destino nas configurações.'`.
--
-- A ESCOLHA DO CONSERTO
--
-- Zerar `calendar_selection_revision` no desconectar consertaria só o primeiro
-- caso; o segundo continuaria dependendo da contagem de linhas de
-- `calendar_connections`. Aqui o `fresh` deixa de ser condição de conexão
-- "nova" e passa a ser a pergunta certa: existe alguma agenda de destino viva
-- do usuário? Viva é `is_destination`, `available`, `access_role` de escrita
-- (`owner`/`writer`) e conexão que não está `disconnected` — `rate_limited`,
-- `token_expired` e `error` são recuo, e trocar a escolha da pessoa por causa de
-- um 429 da outra conta seria perder a escolha. Se não existe, o catálogo
-- limpa destinos mortos (inclusive de outra conexão, para não violar
-- `calendar_connection_calendars_um_destino_key` nem deixar dois destinos para
-- o claim) e marca a primária disponível e gravável da conexão atual.
--
-- O desconectar e o callback não precisam mudar: a revisão segue conferida
-- contra `p_revision` em `fn_google_catalog`, e o incremento ao final mantém a
-- concorrência otimista da seleção. O aviso na tela de agendas quando há
-- conexão `healthy` sem destino é no componente `AgendasConectadas`.

create or replace function public.fn_google_catalog(p_org uuid,p_connection uuid,p_items jsonb,p_revision text)
returns void language plpgsql security definer set search_path=public as $$
declare conn public.calendar_connections; it jsonb; sem_destino boolean;
begin
 select * into conn from public.calendar_connections where organization_id=p_org and id=p_connection;
 if not found then raise exception 'google_connection_unavailable' using errcode='P0002';end if;
 perform 1 from public.user_organizations where organization_id=p_org and user_id=conn.user_id and revoked_at is null for update;
 if not found then raise exception 'google_owner_unavailable' using errcode='42501';end if;
 select * into conn from public.calendar_connections where organization_id=p_org and id=p_connection;
 if conn.status<>'healthy' then raise exception 'google_connection_unavailable' using errcode='42501';end if;
 if conn.calendar_selection_revision::text is distinct from p_revision then raise exception 'google_selection_stale' using errcode='PT409';end if;
 sem_destino:=not exists(select 1 from public.calendar_connection_calendars k join public.calendar_connections x on x.organization_id=k.organization_id and x.id=k.connection_id
  where k.organization_id=p_org and x.user_id=conn.user_id and x.provider='google_calendar' and x.status<>'disconnected' and k.is_destination and k.available and k.access_role in ('owner','writer'));
 for it in select value from jsonb_array_elements(p_items) loop
  insert into public.calendar_connection_calendars(organization_id,connection_id,external_calendar_id,name,time_zone,is_primary,access_role,available,catalog_checked_at,counts_for_conflicts,is_destination,allowed_conference_types)
   values(p_org,p_connection,it->>'id',coalesce(it->>'summaryOverride',it->>'summary',it->>'id'),it->>'timeZone',coalesce((it->>'primary')::boolean,false),it->>'accessRole',not coalesce((it->>'deleted')::boolean,false),now(),
    sem_destino and coalesce((it->>'primary')::boolean,false),false,case when jsonb_typeof(it->'conferenceProperties'->'allowedConferenceSolutionTypes')='array' then array(select jsonb_array_elements_text(it->'conferenceProperties'->'allowedConferenceSolutionTypes')) else null end)
   on conflict(organization_id,connection_id,external_calendar_id) do update set name=excluded.name,time_zone=excluded.time_zone,is_primary=excluded.is_primary,
    allowed_conference_types=excluded.allowed_conference_types,access_role=excluded.access_role,available=excluded.available,catalog_checked_at=excluded.catalog_checked_at,sync_next_attempt_at=now();
 end loop;
 update public.calendar_connection_calendars set available=false,catalog_checked_at=now() where organization_id=p_org and connection_id=p_connection
  and not exists(select 1 from jsonb_array_elements(p_items) v where v->>'id'=external_calendar_id);
 if sem_destino then
  update public.calendar_connection_calendars k set is_destination=false from public.calendar_connections x
   where k.organization_id=p_org and x.organization_id=k.organization_id and x.id=k.connection_id and x.user_id=conn.user_id and k.is_destination;
  update public.calendar_connection_calendars set is_destination=true where organization_id=p_org and connection_id=p_connection and is_primary and available and access_role in ('owner','writer');
 end if;
 update public.calendar_connections set calendar_selection_revision=calendar_selection_revision+1 where organization_id=p_org and id=p_connection;
end;$$;
revoke all on function public.fn_google_catalog(uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.fn_google_catalog(uuid,uuid,jsonb,text) to service_role;
