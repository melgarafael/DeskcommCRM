-- manifest: **Quem pediu para não ser atendido pela IA continua recusado depois de ter os dados apagados.** A anonimização de uma ficha com a recusa do atendimento por IA (`fn_recusou_atendimento_automatizado`) passa a deixar, em `lgpd_marcas_da_recusa_da_ia`, só uma marca irreversível de cada número e de cada `lid` da ficha: HMAC-SHA256 com uma chave da própria instalação (`private.app_secrets`, linha `marca_da_recusa_da_ia`, criada pelo banco, sem variável nova e sem `.env`), sobre a organização, o tipo e o valor canônico (`fn_telefone_da_recusa`). Sem o número, sem nome, sem ligação com a ficha, e com a data arredondada para o fim do dia. O gravador é o gatilho `trg_contacts_recusa_da_ia_marca` (AFTER UPDATE OF is_anonymized), que alcança todo caminho que anonimiza sem redefinir a cascata. Os dois gatilhos de herança da 9844 (`fn_contacts_recusa_da_ia_segue_o_numero`, `fn_contact_phones_recusa_da_ia_segue_o_numero`) passam a consultar a marca quando não acham recusa viva: a ficha que nasce com o número marcado nasce recusada, com a trava, `source = 'marca_da_recusa'` e `declined_at` do momento em que nasce, e o acerto vai para a auditoria (`lgpd.refusal_mark_matched`, sem número). As duas funções ganham `set jit = off`. A tabela é só do servidor (RLS sem policy, `service_role` só lê); a marca não tem prazo de expiração. Prova em `tests/invariants/recusa-da-ia-sobrevive-a-anonimizacao.test.ts`.
--
-- Idempotente: a chave entra com `on conflict do nothing` (reaplicar não a
-- troca), `create table if not exists`, `create or replace function`,
-- `drop trigger if exists` + `create`. Sem id de tenant e sem backfill: quem foi
-- anonimizado antes desta versão já não tem número de onde tirar a marca.
-- Espelho no apêndice do `supabase/baseline.sql`, depois do bloco da 9844 (que
-- define as duas funções de herança redefinidas aqui) e antes da VARREDURA anon.

-- ── 1. A chave da instalação ────────────────────────────────────────────────
-- Gerada pelo próprio banco na primeira aplicação (install, ou o update de quem
-- já tinha instalado), e nunca regravada: o kit regrava do `.env` só as chaves
-- que vêm de lá, e esta não vem. `private` não tem `usage` para nenhum papel da
-- API; só as funções `security definer` abaixo a leem.
insert into private.app_secrets (name, value)
values ('marca_da_recusa_da_ia', pg_catalog.encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (name) do nothing;

-- A marca de um valor nesta organização. A organização e o tipo entram na
-- mensagem: o mesmo número dá marcas diferentes em duas organizações, e o
-- espaço de `lid` não colide com o de telefone. Telefone passa pela régua da
-- recusa (E.164 plausível); `lid` vai sem o `@…`. Nulo para valor nulo ou
-- implausível e para chave ausente: quem consulta deixa passar, como antes.
-- Em plpgsql, e não em SQL: roda por linha gravada, e o plano fica guardado na
-- sessão (medido: uma importação de 4.000 fichas numa organização com marcas
-- custava 2,0 s em SQL e 1,1 s assim; sem marcas, 0,85 s nos dois).
create or replace function private.fn_marca_da_recusa(p_org uuid, p_tipo text, p_valor text)
returns bytea
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_valor text := case p_tipo
    when 'telefone' then public.fn_telefone_da_recusa(p_valor)
    when 'lid' then nullif(pg_catalog.regexp_replace(coalesce(p_valor, ''), '@.*$', ''), '')
  end;
  v_chave text;
begin
  if v_valor is null or p_org is null then
    return null;
  end if;
  select s.value into v_chave from private.app_secrets s where s.name = 'marca_da_recusa_da_ia';
  if v_chave is null then
    return null;
  end if;
  return extensions.hmac(pg_catalog.convert_to('v1|' || p_org::text || '|' || p_tipo || '|' || v_valor, 'UTF8'),
                         pg_catalog.decode(v_chave, 'hex'), 'sha256');
end $$;
revoke all on function private.fn_marca_da_recusa(uuid, text, text) from public, anon, authenticated, service_role;

-- Os 8 primeiros bytes de um HMAC fixo com a chave: identificam a chave com que
-- cada marca foi feita, sem ser a chave. Marca com `chave` diferente da atual
-- não casa mais (restauração parcial de backup), e assim se conta.
create or replace function private.fn_id_da_chave_da_marca_da_recusa()
returns bytea
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.substr(
           extensions.hmac(pg_catalog.convert_to('deskcomm/marca-da-recusa/id', 'UTF8'),
                           pg_catalog.decode(s.value, 'hex'), 'sha256'),
           1, 8)
    from private.app_secrets s
   where s.name = 'marca_da_recusa_da_ia';
$$;
revoke all on function private.fn_id_da_chave_da_marca_da_recusa() from public, anon, authenticated, service_role;

-- ── 2. A tabela ─────────────────────────────────────────────────────────────
-- Sem `contact_id`, sem final do número, sem a data da recusa: nada que diga de
-- quem é a linha. `created_at` arredondado para o fim do dia (UTC), como em
-- `lgpd_marcas_de_apagamento`. A chave primária é o índice da consulta.
create table if not exists public.lgpd_marcas_da_recusa_da_ia (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  marca bytea not null,
  chave bytea not null,
  origem text not null default 'anonimizacao'
    constraint lgpd_marcas_da_recusa_da_ia_origem_check check (origem in ('anonimizacao')),
  created_at timestamptz not null default (pg_catalog.date_trunc('day', pg_catalog.now(), 'UTC') + interval '1 day'),
  primary key (organization_id, marca)
);
comment on table public.lgpd_marcas_da_recusa_da_ia is
  'Marca irreversível (HMAC com a chave da instalação) de cada número e lid de quem recusou o atendimento por IA e foi anonimizado. A ficha que nascer com o número nasce recusada. Só do servidor; sem prazo de expiração.';

-- Só do servidor: RLS ligada e nenhuma policy. Ninguém grava pela API, nem o
-- `service_role`: quem grava é o gatilho abaixo (`security definer`), e a
-- exclusão da organização leva as marcas pela FK.
alter table public.lgpd_marcas_da_recusa_da_ia enable row level security;
revoke all on public.lgpd_marcas_da_recusa_da_ia from public, anon, authenticated, service_role;
grant select on public.lgpd_marcas_da_recusa_da_ia to service_role;

-- ── 3. O gravador ───────────────────────────────────────────────────────────
-- Toda anonimização (o botão, o pedido formal, o store/redact, as fichas
-- absorvidas) passa pelo UPDATE de `is_anonymized` da cascata, e o `old` ainda
-- tem os números. Os extras de `contact_phones` também: o DELETE deles vem
-- depois, em outro comando da cascata. Coleta o número e o `lid` gravados na
-- recusa, os extras dela, os da ficha e os de `contact_phones`.
--
-- O número fora de E.164 (`+0…`, `0…`, `00…`) também deixa marca, na forma
-- brasileira (`0` + DDD) ou internacional (`00` + DDI): marca a mais é o lado
-- seguro, e é só aqui, no gravador.
--
-- Sem trava consultiva por número, de propósito: a anonimização e as marcas
-- confirmam juntas, e a consulta de quem nasce lê ou a recusa viva (antes) ou
-- a marca (depois). Uma trava aqui, tomada com a ficha já alterada, faria
-- deadlock com a ficha nova do mesmo número que espera o índice único.
--
-- A chave é recriada se faltar: anonimizar nunca falha por causa da marca.
create or replace function public.fn_contacts_recusa_da_ia_marca()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recusa jsonb := old.consent -> 'automated_service';
begin
  if not public.fn_recusou_atendimento_automatizado(old.consent) then
    return null;
  end if;
  if jsonb_typeof(v_recusa) is distinct from 'object' then
    v_recusa := '{}'::jsonb;
  end if;

  insert into private.app_secrets (name, value)
  values ('marca_da_recusa_da_ia', pg_catalog.encode(extensions.gen_random_bytes(32), 'hex'))
  on conflict (name) do nothing;

  insert into public.lgpd_marcas_da_recusa_da_ia (organization_id, marca, chave)
  select distinct new.organization_id, m.marca, private.fn_id_da_chave_da_marca_da_recusa()
    from (
      select private.fn_marca_da_recusa(new.organization_id, 'telefone', coalesce(
               public.fn_telefone_da_recusa(t.x),
               case when d.d ~ '^00' then '+' || pg_catalog.substr(d.d, 3)
                    when d.d ~ '^0[1-9]' then '+55' || pg_catalog.substr(d.d, 2) end)) as marca
        from (select v_recusa ->> 'declined_phone' as x
              union all select old.phone_number
              union all select pg_catalog.jsonb_array_elements_text(
                case when jsonb_typeof(v_recusa -> 'declined_extra_phones') = 'array'
                     then v_recusa -> 'declined_extra_phones' else '[]'::jsonb end)
              union all select p.phone_number from public.contact_phones p
               where p.organization_id = new.organization_id and p.contact_id = new.id) as t
        cross join lateral (select pg_catalog.regexp_replace(coalesce(t.x, ''), '\D', '', 'g') as d) as d
      union all
      select private.fn_marca_da_recusa(new.organization_id, 'lid', l.x)
        from (select v_recusa ->> 'declined_wa_lid' as x
              union all select pg_catalog.jsonb_array_elements_text(
                case when jsonb_typeof(v_recusa -> 'declined_extra_lids') = 'array'
                     then v_recusa -> 'declined_extra_lids' else '[]'::jsonb end)
              union all select old.wa_lid
              union all select old.source_metadata ->> 'waha_lid'
              union all select p.wa_lid from public.contact_phones p
               where p.organization_id = new.organization_id and p.contact_id = new.id) as l
    ) as m
   where m.marca is not null
  on conflict (organization_id, marca) do nothing;
  return null;
end $$;
revoke execute on function public.fn_contacts_recusa_da_ia_marca() from public, anon, authenticated, service_role;

drop trigger if exists trg_contacts_recusa_da_ia_marca on public.contacts;
create trigger trg_contacts_recusa_da_ia_marca
  after update of is_anonymized on public.contacts
  for each row when (new.is_anonymized and not coalesce(old.is_anonymized, false))
  execute function public.fn_contacts_recusa_da_ia_marca();

-- ── 4. A ficha que nasce com o número marcado ───────────────────────────────
-- As duas funções de herança da 9844, com o mesmo corpo, mais o caso em que a
-- busca não achou recusa viva: consulta a marca. A recusa herdada leva só
-- `granted`, a data em que ESTA ficha nasce recusada e `source`; nunca a data
-- da marca. Organização sem marca (quase toda) para na sonda do prefixo da
-- chave primária, sem ler a chave nem calcular HMAC.
create or replace function public.fn_contacts_recusa_da_ia_segue_o_numero()
returns trigger
language plpgsql
security definer
set search_path = ''
-- A busca abaixo roda uma vez por linha gravada: plano genérico (sem replanejar
-- a cada linha) e sempre pelos índices parciais, mesmo com a tabela vazia ou
-- a estatística velha, quando o planejador preferiria varrer e a importação
-- em lote ficaria quadrática. Sem JIT: com a varredura desligada, o custo
-- estimado passaria do limite do JIT e cada linha compilaria.
set plan_cache_mode = force_generic_plan
set enable_seqscan = off
set jit = off
as $$
declare
  v_tel text;
  v_lid text;
  v_de uuid;
  v_recusa jsonb;
  v_marca_tel bytea;
  v_marca_lid bytea;
begin
  if coalesce(new.is_anonymized, false) or new.is_merged_into is not null
     or public.fn_recusou_atendimento_automatizado(new.consent) then
    return new;
  end if;
  v_tel := public.fn_telefone_da_recusa(new.phone_number);
  v_lid := nullif(pg_catalog.regexp_replace(coalesce(new.source_metadata ->> 'waha_lid', ''), '@.*$', ''), '');
  if tg_op = 'UPDATE' then
    if v_tel is not distinct from public.fn_telefone_da_recusa(old.phone_number) then v_tel := null; end if;
    if v_lid is not distinct from old.wa_lid then v_lid := null; end if;
  end if;
  if v_tel is null and v_lid is null then
    return new;
  end if;
  if v_tel is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'telefone:' || new.organization_id::text || ':' || v_tel, 0));
  end if;
  if v_lid is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'lid:' || new.organization_id::text || ':' || v_lid, 0));
  end if;

  -- Uma busca por índice parcial, e não um OR: com a estatística velha (a
  -- importação em lote, antes do autovacuum) o OR virava varredura da
  -- organização inteira por linha inserida, e importar N fichas custava N².
  -- Nulo não casa em nenhum ramo (`=` e `?` são estritos).
  select c.id, c.consent -> 'automated_service' into v_de, v_recusa
    from (select c1.* from public.contacts c1
           where c1.organization_id = new.organization_id
             and c1.consent #>> '{automated_service,declined_phone}' = v_tel
          union all
          -- `offset 0`: a organização fica fora deste ramo, senão o planejador a
          -- combina com o índice da organização e lê a organização inteira.
          (select c2.* from public.contacts c2
            where (c2.consent #> '{automated_service,declined_extra_phones}') ? v_tel offset 0)
          union all
          select c3.* from public.contacts c3
           where c3.organization_id = new.organization_id
             and c3.consent #>> '{automated_service,declined_wa_lid}' = v_lid
          union all
          (select c4.* from public.contacts c4
            where (c4.consent #> '{automated_service,declined_extra_lids}') ? v_lid offset 0)) c
   where c.organization_id = new.organization_id
     and c.id <> new.id
     and not coalesce(c.is_anonymized, false)
     and public.fn_recusou_atendimento_automatizado(c.consent)
   order by c.created_at, c.id
   limit 1;
  if v_de is null then
    -- Sem recusa viva: a marca de quem recusou e foi anonimizado (9846).
    if not exists (select 1 from public.lgpd_marcas_da_recusa_da_ia m
                    where m.organization_id = new.organization_id) then
      return new;
    end if;
    -- As marcas calculadas ANTES da consulta, e cada uma numa sonda de igualdade
    -- na chave primária inteira: com a chamada dentro do `where`, o plano genérico
    -- do pg15 com a tabela sem estatística a deixava como filtro e calculava o
    -- HMAC uma vez por marca da organização, por linha gravada (medido: 96 s para
    -- importar 4.000 fichas numa organização com 500 marcas, contra 1,2 s assim).
    v_marca_tel := private.fn_marca_da_recusa(new.organization_id, 'telefone', v_tel);
    v_marca_lid := private.fn_marca_da_recusa(new.organization_id, 'lid', v_lid);
    if not exists (select 1 from public.lgpd_marcas_da_recusa_da_ia m
                    where m.organization_id = new.organization_id and m.marca = v_marca_tel)
       and not exists (select 1 from public.lgpd_marcas_da_recusa_da_ia m
                        where m.organization_id = new.organization_id and m.marca = v_marca_lid) then
      return new;
    end if;
    v_recusa := jsonb_build_object(
      'granted', false,
      'declined_at', pg_catalog.to_char(pg_catalog.now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'source', 'marca_da_recusa');
    insert into public.api_audit_log (organization_id, action, actor_user_id, resource_type, resource_id, metadata, bypassed_rls)
    values (new.organization_id, 'lgpd.refusal_mark_matched', auth.uid(), 'contact', new.id,
            jsonb_build_object('via', 'marca_da_recusa'), true);
  end if;

  new.consent := case when jsonb_typeof(new.consent) = 'object' then new.consent else '{}'::jsonb end
    || jsonb_build_object('automated_service', public.fn_fatos_da_recusa(v_recusa));
  new.force_human := true;
  new.ai_authorized_at := null;
  new.ai_authorized_reason := null;
  return new;
end $$;
revoke execute on function public.fn_contacts_recusa_da_ia_segue_o_numero() from public, anon, authenticated, service_role;

create or replace function public.fn_contact_phones_recusa_da_ia_segue_o_numero()
returns trigger
language plpgsql
security definer
set search_path = ''
-- A busca abaixo roda uma vez por linha gravada: plano genérico (sem replanejar
-- a cada linha) e sempre pelos índices parciais, mesmo com a tabela vazia ou
-- a estatística velha, quando o planejador preferiria varrer e a importação
-- em lote ficaria quadrática. Sem JIT, pelo mesmo motivo da função irmã.
set plan_cache_mode = force_generic_plan
set enable_seqscan = off
set jit = off
as $$
declare
  v_de uuid;
  v_recusa jsonb;
  v_lid text := nullif(new.wa_lid, '');
  v_marca_tel bytea;
  v_marca_lid bytea;
begin
  if tg_op = 'UPDATE'
     and new.phone_number is not distinct from old.phone_number
     and new.wa_lid is not distinct from old.wa_lid
     and new.contact_id is not distinct from old.contact_id then
    return null;
  end if;
  if new.phone_number is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'telefone:' || new.organization_id::text || ':' || new.phone_number, 0));
  end if;
  if v_lid is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'lid:' || new.organization_id::text || ':' || v_lid, 0));
  end if;

  if public.fn_contato_recusou_atendimento_automatizado(new.organization_id, new.contact_id) then
    -- A guarda de `contacts` acrescenta o extra à recusa.
    update public.contacts c set consent = c.consent
     where c.id = new.contact_id and c.organization_id = new.organization_id;
    return null;
  end if;

  -- Uma busca por índice parcial, como em fn_contacts_recusa_da_ia_segue_o_numero.
  select c.id, c.consent -> 'automated_service' into v_de, v_recusa
    from (select c1.* from public.contacts c1
           where c1.organization_id = new.organization_id
             and c1.consent #>> '{automated_service,declined_phone}' = new.phone_number
          union all
          -- `offset 0`: a organização fica fora deste ramo, senão o planejador a
          -- combina com o índice da organização e lê a organização inteira.
          (select c2.* from public.contacts c2
            where (c2.consent #> '{automated_service,declined_extra_phones}') ? new.phone_number offset 0)
          union all
          select c3.* from public.contacts c3
           where c3.organization_id = new.organization_id
             and c3.consent #>> '{automated_service,declined_wa_lid}' = v_lid
          union all
          (select c4.* from public.contacts c4
            where (c4.consent #> '{automated_service,declined_extra_lids}') ? v_lid offset 0)) c
   where c.organization_id = new.organization_id
     and c.id <> new.contact_id
     and not coalesce(c.is_anonymized, false)
     and public.fn_recusou_atendimento_automatizado(c.consent)
   order by c.created_at, c.id
   limit 1;
  if v_de is null then
    -- Sem recusa viva: a marca de quem recusou e foi anonimizado (9846).
    if not exists (select 1 from public.lgpd_marcas_da_recusa_da_ia m
                    where m.organization_id = new.organization_id) then
      return null;
    end if;
    -- As marcas calculadas ANTES da consulta, e cada uma numa sonda de igualdade
    -- na chave primária inteira: com a chamada dentro do `where`, o plano genérico
    -- do pg15 com a tabela sem estatística a deixava como filtro e calculava o
    -- HMAC uma vez por marca da organização, por linha gravada (medido: 96 s para
    -- importar 4.000 fichas numa organização com 500 marcas, contra 1,2 s assim).
    v_marca_tel := private.fn_marca_da_recusa(new.organization_id, 'telefone', new.phone_number);
    v_marca_lid := private.fn_marca_da_recusa(new.organization_id, 'lid', v_lid);
    if not exists (select 1 from public.lgpd_marcas_da_recusa_da_ia m
                    where m.organization_id = new.organization_id and m.marca = v_marca_tel)
       and not exists (select 1 from public.lgpd_marcas_da_recusa_da_ia m
                        where m.organization_id = new.organization_id and m.marca = v_marca_lid) then
      return null;
    end if;
    v_recusa := jsonb_build_object(
      'granted', false,
      'declined_at', pg_catalog.to_char(pg_catalog.now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'source', 'marca_da_recusa');
  end if;
  update public.contacts c set
    consent = pg_catalog.jsonb_set(case when jsonb_typeof(c.consent) = 'object' then c.consent else '{}'::jsonb end,
                                   '{automated_service}', public.fn_fatos_da_recusa(v_recusa)),
    force_human = true,
    ai_authorized_at = null,
    ai_authorized_reason = null
   where c.id = new.contact_id and c.organization_id = new.organization_id
     and c.is_merged_into is null and not coalesce(c.is_anonymized, false);
  if found and v_de is null then
    insert into public.api_audit_log (organization_id, action, actor_user_id, resource_type, resource_id, metadata, bypassed_rls)
    values (new.organization_id, 'lgpd.refusal_mark_matched', auth.uid(), 'contact', new.contact_id,
            jsonb_build_object('via', 'marca_da_recusa'), true);
  end if;
  return null;
end $$;
revoke execute on function public.fn_contact_phones_recusa_da_ia_segue_o_numero() from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
