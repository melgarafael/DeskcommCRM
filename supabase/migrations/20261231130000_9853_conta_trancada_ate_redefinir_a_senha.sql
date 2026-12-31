-- manifest: A conta que erra a senha 20 vezes em 24 horas fica trancada até a senha ser redefinida pelo e-mail ou um administrador destrancar. A contagem e a trava saem da memória do app e vão para `auth_falhas_de_login`, pelo hash do e-mail apresentado (exista ou não a conta), então sobrevivem a reinício. `fn_registrar_falha_de_login` conta uma falha e diz se ela trancou; `fn_limite_de_tentativas_do_auth` (9791) passa a recusar a conta trancada e a contar também as falhas que chegam direto ao serviço de login.
--
-- A tela e o serviço de login veem a MESMA falha, então cada origem tem a sua
-- contagem: somadas, uma tentativa pela tela valeria por duas.

create table if not exists public.auth_falhas_de_login (
  email_hash text primary key check (email_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid references auth.users(id) on delete cascade,
  falhas_na_tela timestamptz[] not null default '{}',
  falhas_no_servico timestamptz[] not null default '{}',
  trancada_em timestamptz,
  atualizada_em timestamptz not null default now()
);

create index if not exists auth_falhas_de_login_user_idx
  on public.auth_falhas_de_login (user_id) where user_id is not null;
create index if not exists auth_falhas_de_login_expurgo_idx
  on public.auth_falhas_de_login (atualizada_em) where trancada_em is null;

comment on table public.auth_falhas_de_login is
  'Falhas de senha das últimas 24 horas e a trava longa de cada conta, pelo hash do e-mail apresentado. Da pessoa, não do tenant: RLS ligada sem policy; só o servidor lê, escreve e apaga.';

alter table public.auth_falhas_de_login enable row level security;
revoke all on table public.auth_falhas_de_login from public, anon, authenticated;
grant select, insert, update, delete on table public.auth_falhas_de_login to service_role;

create or replace function public.fn_registrar_falha_de_login(p_email text, p_origem text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_email));
  v_corte timestamptz := now() - interval '24 hours';
  v_linha public.auth_falhas_de_login;
  v_falhas timestamptz[];
begin
  if p_origem is null or p_origem not in ('tela', 'servico') then
    raise exception 'origem invalida: %', p_origem using errcode = '22023';
  end if;

  delete from public.auth_falhas_de_login
   where email_hash in (
     select f.email_hash from public.auth_falhas_de_login f
      where f.trancada_em is null and f.atualizada_em < v_corte
      limit 50 for update skip locked);

  insert into public.auth_falhas_de_login as f (email_hash, user_id)
  values (
    encode(sha256(convert_to(v_email, 'UTF8')), 'hex'),
    (select u.id from auth.users u where u.email = v_email order by u.created_at limit 1))
  on conflict (email_hash) do update set user_id = excluded.user_id
  returning * into v_linha;

  if v_linha.trancada_em is not null then
    return false;
  end if;

  select array_agg(x) into v_falhas
    from unnest(case p_origem when 'tela' then v_linha.falhas_na_tela else v_linha.falhas_no_servico end) x
   where x > v_corte;
  v_falhas := coalesce(v_falhas, '{}') || now();

  update public.auth_falhas_de_login
     set falhas_na_tela = case p_origem when 'tela' then v_falhas else falhas_na_tela end,
         falhas_no_servico = case p_origem when 'servico' then v_falhas else falhas_no_servico end,
         trancada_em = case when cardinality(v_falhas) >= 20 then now() end,
         atualizada_em = now()
   where email_hash = v_linha.email_hash;

  return cardinality(v_falhas) >= 20;
end;
$$;

revoke execute on function public.fn_registrar_falha_de_login(text, text) from public, anon, authenticated;
grant execute on function public.fn_registrar_falha_de_login(text, text) to service_role;

create or replace function public.fn_limite_de_tentativas_do_auth(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mfa boolean := event ? 'factor_id';
  v_hoje date := (now() at time zone 'utc')::date;
  v_linha public.auth_tentativas;
  v_falhas integer;
  v_email text;
begin
  -- O upsert trava a linha da conta: tentativas simultâneas entram em fila e
  -- cada uma lê o que a anterior gravou.
  insert into public.auth_tentativas as t (user_id, tipo, dia)
  values ((event->>'user_id')::uuid, case when v_mfa then 'mfa' else 'senha' end, v_hoje)
  on conflict (user_id, tipo) do update
    set falhas = case when t.dia >= excluded.dia then t.falhas else 0 end,
        dia = greatest(t.dia, excluded.dia)
  returning * into v_linha;

  if not v_mfa then
    select lower(btrim(u.email)) into v_email from auth.users u where u.id = v_linha.user_id;
    if exists (
      select 1 from public.auth_falhas_de_login f
       where f.email_hash = encode(sha256(convert_to(v_email, 'UTF8')), 'hex')
         and f.trancada_em is not null
    ) then
      return jsonb_build_object('decision', 'reject', 'message', 'Invalid login credentials');
    end if;
  end if;

  if v_linha.bloqueado_ate > now() then
    if v_mfa then
      -- `error`, e não `decision: reject`: a recusa por decisão encerra todas as
      -- sessões da pessoa, em todos os aparelhos.
      return jsonb_build_object('error', jsonb_build_object(
        'http_code', 429, 'message', 'Muitas tentativas. Aguarde e tente de novo.'));
    end if;
    -- A mesma resposta de senha errada: o bloqueio não diz se a conta existe.
    return jsonb_build_object('decision', 'reject', 'message', 'Invalid login credentials');
  end if;

  if not coalesce((event->>'valid')::boolean, false) then
    v_falhas := v_linha.falhas + 1;
    update public.auth_tentativas
       set falhas = v_falhas,
           bloqueado_ate = case
             when v_mfa and v_falhas >= 15 then (v_linha.dia + 1)::timestamp at time zone 'utc'
             when v_mfa and v_falhas % 3 = 0 then now() + interval '1 minute'
             when not v_mfa and v_falhas >= 10 then now() + interval '30 minutes'
             when not v_mfa and v_falhas >= 5 then now() + interval '5 minutes'
           end
     where user_id = v_linha.user_id and tipo = v_linha.tipo;
    if v_email <> '' then
      perform public.fn_registrar_falha_de_login(v_email, 'servico');
    end if;
  end if;

  return jsonb_build_object('decision', 'continue');
end;
$$;

revoke execute on function public.fn_limite_de_tentativas_do_auth(jsonb)
  from public, anon, authenticated, service_role;

do $$
begin
  if to_regrole('supabase_auth_admin') is not null then
    grant execute on function public.fn_limite_de_tentativas_do_auth(jsonb) to supabase_auth_admin;
  end if;
end $$;

notify pgrst, 'reload schema';
