-- manifest: **O aviso de agenda parada passa a dizer QUAL agenda e DESDE QUANDO (#6764).** `fn_agenda_ocupacao_google_do_dono` passa a devolver também `connection_id`, `connection_provider` e `connection_last_sync_at` junto das cinco colunas de ocupação; a coleta deduplica o aviso por CONEXÃO, com o nome do provedor (`Google` / `Microsoft`) e `desde` em ISO — e a tela formata essa data. A conexão caída continua OCUPANDO (a régua de ocupação não muda); só a informação do aviso fica precisa. Título, descrição e participantes do evento seguem fora do retorno.
--
-- A função mudou o TIPO de retorno (cinco → oito colunas): `create or replace`
-- não muda tipo de retorno em Postgres, então o caminho idempotente é
-- `drop function if exists` seguido de `create function`, com os mesmos grants
-- depois (revoke de public/anon, grant a authenticated/service_role).
--
-- As guardas de pertencimento são as mesmas da migration 0260: a RLS de
-- `calendar_connections` esconde a conexão do dono de um atendente, e sem
-- atravessá-la só o que a pessoa logada enxerga conta como ocupação (#879).

drop function if exists public.fn_agenda_ocupacao_google_do_dono(uuid, uuid, timestamptz, timestamptz);

create function public.fn_agenda_ocupacao_google_do_dono(
  p_org uuid,
  p_owner uuid,
  p_de timestamptz,
  p_ate timestamptz
)
returns table (
  starts_at timestamptz,
  ends_at timestamptz,
  transparency text,
  status text,
  connection_status text,
  connection_id uuid,
  connection_provider text,
  connection_last_sync_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select e.starts_at,
         e.ends_at,
         e.transparency,
         e.status,
         c.status,
         c.id,
         c.provider,
         c.last_sync_at
    from public.calendar_selected_external_events e
    join public.calendar_connections c
      on c.organization_id = e.organization_id
     and c.id = e.connection_id
   where (auth.uid() is null
          or p_org in (select public.fn_user_org_ids())
          or public.fn_is_platform_admin())
     and e.organization_id = p_org
     and c.user_id = p_owner
     -- Cruzamento ESTRITO, a régua de `colide`: encostar não é ocupar.
     and e.starts_at < p_ate
     and e.ends_at > p_de;
$$;

revoke execute on function public.fn_agenda_ocupacao_google_do_dono(uuid, uuid, timestamptz, timestamptz) from public, anon;
grant  execute on function public.fn_agenda_ocupacao_google_do_dono(uuid, uuid, timestamptz, timestamptz) to authenticated, service_role;

notify pgrst, 'reload schema';
