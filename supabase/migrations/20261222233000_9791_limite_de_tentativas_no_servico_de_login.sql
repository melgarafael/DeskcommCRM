-- manifest: O serviço de login conta as tentativas de senha e de segundo fator por conta, com a mesma régua de `lib/auth/rate-limit.ts`: tabela `auth_tentativas` (só o servidor lê e apaga) e `fn_limite_de_tentativas_do_auth(jsonb)`, a função dos ganchos de tentativa de senha e de MFA do GoTrue, executável só por `supabase_auth_admin`. Sozinha, a migration não muda o login: quem liga os ganchos é o kit (servidor único), depois de conferir que a função está no banco.
--
-- A RÉGUA (a de `lib/auth/rate-limit.ts`; mudou lá, muda aqui):
--   senha: 5 falhas no dia UTC = 5 min; da 10ª em diante = 30 min a cada falha.
--   segundo fator: 1 min a cada 3 falhas; 15 no dia = até a meia-noite UTC.
--
-- O EQUILÍBRIO: o bloqueio de senha tem sempre fim curto, a tentativa feita
-- durante ele não conta nem o renova, quem já está conectado continua conectado
-- e a troca de senha pelo e-mail apaga a contagem na hora. O do segundo fator só
-- é alcançado por quem já passou da senha, e o código de recuperação o apaga.

create table if not exists public.auth_tentativas (
  user_id uuid not null references auth.users(id) on delete cascade,
  tipo text not null check (tipo in ('senha', 'mfa')),
  dia date not null,
  falhas integer not null default 0,
  bloqueado_ate timestamptz,
  primary key (user_id, tipo)
);

comment on table public.auth_tentativas is
  'Falhas de senha e de segundo fator por conta no dia UTC, contadas pelo serviço de login. Da pessoa, não do tenant: RLS ligada sem policy; escrita só por fn_limite_de_tentativas_do_auth, apagada pelo servidor quando a senha é trocada ou o fator é removido.';

alter table public.auth_tentativas enable row level security;
revoke all on table public.auth_tentativas from public, anon, authenticated;
grant select, insert, update, delete on table public.auth_tentativas to service_role;

-- Contrato dos ganchos (GoTrue v2.196.0): entra {user_id, valid, factor_id?} —
-- `factor_id` só vem no de MFA —, sai {decision}. A função roda numa transação
-- própria do GoTrue, que é confirmada também na recusa.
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
begin
  -- O upsert trava a linha da conta: tentativas simultâneas entram em fila e
  -- cada uma lê o que a anterior gravou.
  insert into public.auth_tentativas as t (user_id, tipo, dia)
  values ((event->>'user_id')::uuid, case when v_mfa then 'mfa' else 'senha' end, v_hoje)
  on conflict (user_id, tipo) do update
    set falhas = case when t.dia >= excluded.dia then t.falhas else 0 end,
        dia = greatest(t.dia, excluded.dia)
  returning * into v_linha;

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
  end if;

  return jsonb_build_object('decision', 'continue');
end;
$$;

revoke execute on function public.fn_limite_de_tentativas_do_auth(jsonb)
  from public, anon, authenticated, service_role;

-- O papel do GoTrue só existe onde há Supabase Auth.
do $$
begin
  if to_regrole('supabase_auth_admin') is not null then
    grant usage on schema public to supabase_auth_admin;
    grant execute on function public.fn_limite_de_tentativas_do_auth(jsonb) to supabase_auth_admin;
  end if;
end $$;

notify pgrst, 'reload schema';
