-- manifest: **Quem pediu para não ser atendido pela IA continua recusado depois de ter os dados apagados.** A anonimização de uma ficha com a recusa do atendimento por IA (`fn_recusou_atendimento_automatizado`) passa a deixar, em `lgpd_marcas_da_recusa_da_ia`, só uma marca irreversível de cada número e de cada `lid` da ficha: HMAC-SHA256 com uma chave da própria instalação (`private.app_secrets`, linha `marca_da_recusa_da_ia`, criada pelo banco, sem variável nova e sem `.env`), sobre a organização, o tipo e o valor canônico (`fn_telefone_da_recusa`). Sem o número, sem nome, sem ligação com a ficha, e com a data arredondada para o fim do dia. O gravador é o gatilho `trg_contacts_recusa_da_ia_marca` (AFTER UPDATE OF is_anonymized), que alcança todo caminho que anonimiza sem redefinir a cascata. Os dois gatilhos de herança da 9844 (`fn_contacts_recusa_da_ia_segue_o_numero`, `fn_contact_phones_recusa_da_ia_segue_o_numero`) passam a consultar a marca quando não acham recusa viva: a ficha que nasce com o número marcado nasce recusada, com a trava, `source = 'marca_da_recusa'` e `declined_at` do momento em que nasce, e o acerto vai para a auditoria (`lgpd.refusal_mark_matched`, sem número). As duas funções ganham `set jit = off` e a de `contacts` um quinto ramo de busca, pelo telefone canônico da ficha que recusou (a recusa gravada com o telefone vazio). O `lid` da marca vem só da recusa (`declined_wa_lid`, `declined_extra_lids`), e a guarda da 9844 passa a aceitar na recusa (`declined_wa_lid` ou os extras) só o `lid` de quem escreve confiável: o que a ingestão confirma (`fn_upsert_wa_contact` liga `deskcomm.lid_confirmado_pela_ingestao`, local à transação, quando acha a ficha também pelo número, ou quando a ficha nasce) ou o que outro escritor de dentro do banco traz; o `lid` que a sessão ou a API puseram em `source_metadata`, antes ou depois da recusa, não entra. Toda ficha anonimizada fica com `force_human = true` (`trg_contacts_anonimizada_fica_com_a_equipe`, mais o preenchimento das já anonimizadas, sem mexer em `updated_at`). `fn_upsert_wa_contact` não devolve ficha anonimizada e reconfere a gravação, ou a ficha com leitura travada quando não há o que gravar, depois da espera pela linha: a mensagem que chega durante a anonimização não devolve o número à ficha anonimizada, e o contato nasce de novo. A tabela é só do servidor (RLS sem policy, `service_role` só lê); a marca não tem prazo de expiração. Prova em `tests/invariants/recusa-da-ia-sobrevive-a-anonimizacao.test.ts`.
--
-- Idempotente: a chave entra com `on conflict do nothing` (reaplicar não a
-- troca), `create table if not exists`, `create or replace function`,
-- `drop trigger if exists` + `create`. Sem id de tenant e sem backfill de
-- marca: quem foi anonimizado antes desta versão já não tem número de onde
-- tirá-la. O único preenchimento é o de `force_human` (seção 5), que só toca
-- ficha anonimizada sem a trava.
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
-- depois, em outro comando da cascata. Coleta o número gravado na recusa, os
-- extras dela, o da ficha e os de `contact_phones`. O `lid` vem só da recusa
-- (`declined_wa_lid` e `declined_extra_lids`), que só o banco grava: um `lid`
-- escrito pela tela em `source_metadata` não vira marca.
--
-- O número fora de E.164 (`+0…`, `0…`, `00…`) também deixa marca, na forma
-- brasileira (`0` + DDD) ou internacional (`00` + DDI): marca a mais é o lado
-- seguro, e é só aqui, no gravador.
--
-- Sem trava consultiva por número, de propósito: a anonimização e as marcas
-- confirmam juntas. A ficha nova do mesmo número que chega antes do commit
-- espera o índice único (`uniq_contacts_org_phone`) na versão antiga da ficha,
-- e a busca da herança enxerga essa versão pelo `phone_number`, pelos números
-- da recusa ou pelos extras; depois do commit, enxerga a marca. Uma trava
-- aqui, tomada com a ficha já alterada, é a ordem inversa da de quem nasce
-- (trava, depois o índice único): as duas poderiam esperar uma pela outra.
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
             ) as l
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
            where (c4.consent #> '{automated_service,declined_extra_lids}') ? v_lid offset 0)
          union all
          -- O número só no telefone da ficha (a recusa gravada com ele vazio): é o
          -- que a ficha que nasce com o mesmo número enxerga enquanto a
          -- anonimização dessa ficha ainda não confirmou (9846). Pela forma
          -- canônica, que só o índice dela casa nas duas colunas: com a
          -- igualdade crua, o plano genérico sem estatística escolhia este
          -- mesmo índice só pela organização e lia a organização inteira.
          select c5.* from public.contacts c5
           where c5.organization_id = new.organization_id
             and public.fn_telefone_canonico(c5.phone_number) = v_tel
             and c5.phone_number is not null
             and c5.is_merged_into is null) c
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
            where (c4.consent #> '{automated_service,declined_extra_lids}') ? v_lid offset 0)
) c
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


-- ── 4b. O `lid` só entra na recusa vindo de quem escreve confiável ─────────
-- A guarda da 9844, com o mesmo corpo, mais uma regra só para o `lid`: ele
-- entra na recusa (em `declined_wa_lid`, quando ainda não há, ou nos extras)
-- só quando veio de quem escreve confiável. Isto é: a ingestão o confirmou
-- nesta escrita (`deskcomm.lid_confirmado_pela_ingestao`, local à transação,
-- ligada por `fn_upsert_wa_contact`), ou outro escritor de dentro do banco o
-- trouxe nesta escrita. O `lid` que a sessão ou a API puseram em
-- `source_metadata`, antes ou depois da recusa, não entra, e a marca lê só o
-- que a recusa gravou.
create or replace function public.fn_contacts_recusa_da_ia_presa_ao_titular()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_sessao boolean := current_user in ('authenticated', 'anon');
  v_de_dentro boolean := current_user not in ('authenticated', 'anon', 'service_role');
  v_liberado boolean := current_user not in ('authenticated', 'anon')
    and coalesce(current_setting('deskcomm.reconsentimento_do_titular', true), '') = 'on';
  v_antes jsonb;
  v_depois jsonb;
  v_chave text;
  v_valor text;
  v_base_tel jsonb := '[]'::jsonb;
  v_base_lid jsonb := '[]'::jsonb;
  v_lid_antes text := case when tg_op = 'UPDATE'
    then nullif(pg_catalog.regexp_replace(coalesce(old.source_metadata ->> 'waha_lid', ''), '@.*$', ''), '') end;
  v_lid_depois text := case when tg_op <> 'DELETE'
    then nullif(pg_catalog.regexp_replace(coalesce(new.source_metadata ->> 'waha_lid', ''), '@.*$', ''), '') end;
  v_lid_da_ingestao text := nullif(current_setting('deskcomm.lid_confirmado_pela_ingestao', true), '');
  v_lid_confiavel text;
begin
  if tg_op = 'DELETE' then
    -- A exclusão em cascata da organização passa: nela a organização já saiu.
    if public.fn_recusou_atendimento_automatizado(old.consent)
       and not coalesce(old.is_anonymized, false)
       and not v_liberado
       and exists (select 1 from public.organizations o where o.id = old.organization_id) then
      raise exception 'recusa_da_ia_so_pelo_titular'
        using errcode = '42501',
              detail = 'A ficha de quem recusou o atendimento por IA não é apagada; a anonimização segue disponível.';
    end if;
    return old;
  end if;

  -- A anonimização passa sempre (ela já é só do servidor).
  if coalesce(new.is_anonymized, false) or v_liberado then
    return new;
  end if;

  -- (9846) A procedência do `lid` desta escrita. A chave da ingestão só vale
  -- fora da sessão e para o `lid` que está nesta linha.
  v_lid_confiavel := case
    when not v_de_dentro or v_lid_depois is null then null
    when v_lid_da_ingestao is not null then
      case when v_lid_da_ingestao = v_lid_depois then v_lid_depois end
    when v_lid_depois is distinct from v_lid_antes then v_lid_depois
  end;

  if tg_op = 'UPDATE' and public.fn_recusou_atendimento_automatizado(old.consent) then
    if not public.fn_recusou_atendimento_automatizado(new.consent) then
      raise exception 'recusa_da_ia_so_pelo_titular'
        using errcode = '42501', detail = 'A recusa do atendimento por IA só é desfeita pelo titular.';
    end if;
    if old.force_human and not coalesce(new.force_human, false) then
      raise exception 'recusa_da_ia_so_pelo_titular'
        using errcode = '42501', detail = 'Quem recusou o atendimento por IA segue com a equipe.';
    end if;
    -- A sessão não troca nem apaga o número nem o `lid` que a ficha já tinha.
    -- Completar o que estava vazio continua livre; a ingestão (servidor) também.
    if v_sessao and (
         (public.fn_telefone_canonico(old.phone_number) is not null
          and public.fn_telefone_canonico(new.phone_number)
                is distinct from public.fn_telefone_canonico(old.phone_number))
      or (v_lid_antes is not null and v_lid_depois is distinct from v_lid_antes)
    ) then
      raise exception 'recusa_da_ia_so_pelo_titular'
        using errcode = '42501', detail = 'O telefone e o WhatsApp de quem recusou o atendimento por IA não mudam pela tela.';
    end if;

    v_antes := old.consent -> 'automated_service';
    if jsonb_typeof(v_antes) is distinct from 'object' then
      v_antes := '{}'::jsonb;
    end if;
    v_depois := new.consent -> 'automated_service';
    if jsonb_typeof(v_depois) is distinct from 'object' then
      v_depois := jsonb_build_object('granted', false, 'valor_original', v_depois);
    end if;

    -- Gravado (não nulo) não muda: mandado diferente é recusado, omitido é mantido.
    foreach v_chave in array array['declined_phone', 'declined_wa_lid'] loop
      if coalesce(jsonb_typeof(v_antes -> v_chave), 'null') <> 'null' then
        -- Quem é de dentro do banco (a fusão trazendo a recusa da absorvida) não
        -- troca: o número da ficha fica, e o da absorvida já está nos extras dela.
        if not v_de_dentro and v_depois ? v_chave and (v_depois -> v_chave) is distinct from (v_antes -> v_chave) then
          raise exception 'recusa_da_ia_so_pelo_titular'
            using errcode = '42501', detail = 'O número gravado na recusa do atendimento por IA não muda.';
        end if;
        v_depois := v_depois || jsonb_build_object(v_chave, v_antes -> v_chave);
      end if;
    end loop;

    -- Ainda não gravado: o da ficha antes desta escrita; o que a escrita traz
    -- só vale vindo de dentro do banco (a ingestão completando o número).
    if coalesce(jsonb_typeof(v_antes -> 'declined_phone'), 'null') = 'null' then
      v_valor := coalesce(public.fn_telefone_da_recusa(old.phone_number),
                          case when v_de_dentro then public.fn_telefone_da_recusa(new.phone_number) end);
      v_depois := v_depois || jsonb_build_object(
        'declined_phone', v_valor,
        'declined_phone_origem', case
          when not (v_antes ? 'declined_phone_origem') then 'backfill'
          when v_valor is null then v_antes ->> 'declined_phone_origem'
          else 'preenchido_depois' end);
    else
      v_depois := v_depois || jsonb_build_object('declined_phone_origem', v_antes -> 'declined_phone_origem');
    end if;
    -- (9846) O `lid` ainda não gravado só entra vindo de quem escreve
    -- confiável: o que já estava na ficha pode ter sido posto pela sessão.
    if coalesce(jsonb_typeof(v_antes -> 'declined_wa_lid'), 'null') = 'null' then
      v_depois := v_depois || jsonb_build_object('declined_wa_lid', v_lid_confiavel);
    end if;
    if jsonb_typeof(v_antes -> 'declined_extra_phones') = 'array' then
      v_base_tel := v_antes -> 'declined_extra_phones';
    end if;
    if jsonb_typeof(v_antes -> 'declined_extra_lids') = 'array' then
      v_base_lid := v_antes -> 'declined_extra_lids';
    end if;

  elsif public.fn_recusou_atendimento_automatizado(new.consent) then
    -- Recusa nova: o número é o da ficha neste momento.
    v_depois := new.consent -> 'automated_service';
    if jsonb_typeof(v_depois) is distinct from 'object' then
      v_depois := jsonb_build_object('granted', false, 'valor_original', v_depois);
    end if;
    if v_de_dentro and v_depois ? 'declined_phone'
       and (v_depois ->> 'declined_phone') is not distinct from public.fn_telefone_da_recusa(v_depois ->> 'declined_phone') then
      if jsonb_typeof(v_depois -> 'declined_extra_phones') = 'array' then
        v_base_tel := v_depois -> 'declined_extra_phones';
      end if;
      if jsonb_typeof(v_depois -> 'declined_extra_lids') = 'array' then
        v_base_lid := v_depois -> 'declined_extra_lids';
      end if;
    else
      v_depois := v_depois || jsonb_build_object(
        'declined_phone', public.fn_telefone_da_recusa(new.phone_number),
        -- (9846) Só o `lid` de quem escreve confiável, nunca o que já estava em
        -- `source_metadata` antes da recusa.
        'declined_wa_lid', v_lid_confiavel,
        'declined_phone_origem', 'na_recusa');
    end if;

  else
    return new;
  end if;

  -- (9846) O `lid` confiável desta escrita, diferente do que a recusa já tem,
  -- entra nos extras dela: a pessoa que volta só por ele segue recusada,
  -- também depois da anonimização.
  if v_lid_confiavel is not null
     and v_lid_confiavel is distinct from (v_depois ->> 'declined_wa_lid') then
    v_base_lid := v_base_lid || pg_catalog.to_jsonb(v_lid_confiavel);
  end if;

  -- Os números extras da ficha entram na recusa, e dela não saem.
  select coalesce((select jsonb_agg(distinct x order by x) from (
           select jsonb_array_elements_text(v_base_tel) as x
           union select t.phone_number from public.contact_phones t
            where t.organization_id = new.organization_id and t.contact_id = new.id and t.phone_number is not null) s), '[]'::jsonb),
         coalesce((select jsonb_agg(distinct x order by x) from (
           select jsonb_array_elements_text(v_base_lid) as x
           union select t.wa_lid from public.contact_phones t
            where t.organization_id = new.organization_id and t.contact_id = new.id and t.wa_lid is not null) s), '[]'::jsonb)
    into v_base_tel, v_base_lid;
  v_depois := v_depois || jsonb_build_object('declined_extra_phones', v_base_tel, 'declined_extra_lids', v_base_lid);

  new.consent := pg_catalog.jsonb_set(new.consent, '{automated_service}', v_depois);
  return new;
end $$;
revoke execute on function public.fn_contacts_recusa_da_ia_presa_ao_titular() from public, anon, authenticated, service_role;

-- ── 5. A ficha anonimizada fica com a equipe, e todas do mesmo jeito ────────
-- `force_human` constante (verdadeiro) em toda ficha anonimizada: a ficha
-- anonimizada nunca volta à IA, e o campo deixa de distinguir quem tinha
-- recusado de quem não tinha.
create or replace function public.fn_contacts_anonimizada_fica_com_a_equipe()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.force_human := true;
  return new;
end $$;
revoke execute on function public.fn_contacts_anonimizada_fica_com_a_equipe() from public, anon, authenticated, service_role;

drop trigger if exists trg_contacts_anonimizada_fica_com_a_equipe on public.contacts;
create trigger trg_contacts_anonimizada_fica_com_a_equipe
  before insert or update of is_anonymized, force_human on public.contacts
  for each row when (new.is_anonymized)
  execute function public.fn_contacts_anonimizada_fica_com_a_equipe();

-- As fichas já anonimizadas, uma vez. `updated_at` fica como está (molde da
-- 9844). Reaplicar não toca nada: só a anonimizada sem a trava.
do $anonimizadas$
begin
  alter table public.contacts disable trigger trg_contacts_updated_at;
  update public.contacts c set force_human = true
   where c.is_anonymized and c.force_human is distinct from true;
  alter table public.contacts enable trigger trg_contacts_updated_at;
end $anonimizadas$;

-- ── 6. A mensagem que chega durante a anonimização ──────────────────────────
-- `fn_upsert_wa_contact` com o corpo da última definição, mais: a busca não
-- devolve ficha anonimizada, e a gravação é reconferida depois da espera pela
-- linha. A mensagem que chega enquanto a anonimização não confirmou não grava
-- o número de volta na ficha anonimizada: o contato nasce de novo, e a ficha
-- nova herda a recusa pela marca.
create or replace function public.fn_upsert_wa_contact(
  p_org uuid, p_kind text, p_phone text, p_lid text, p_chat_id text, p_notify text
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_extra uuid;
  v_conflito text;
  v_lid text := nullif(regexp_replace(coalesce(p_lid, ''), '@.*$', ''), '');
  v_phone text := nullif(p_phone, '');
  v_canon text;
  v_digits text;
  v_alt text;
  v_telefone_antes text;
  v_tag text;
  v_anonimizada boolean;
  v_em_alteracao boolean;
  v_lid_confirmado text;
  v_gravou boolean;
begin
  -- Celular BR de 12 dígitos (local 6–9) ganha o nono. A grafia sem o 9 fica
  -- em v_alt só para a BUSCA — não se escreve mais.
  if v_phone is not null then
    v_digits := regexp_replace(v_phone, '\D', '', 'g');
    if v_digits ~ '^55[1-9][0-9][6-9][0-9]{7}$' then
      v_alt := '+' || v_digits;
      v_phone := '+55' || substring(v_digits from 3 for 2) || '9' || substring(v_digits from 5);
    elsif v_digits ~ '^55[1-9][0-9]9[6-9][0-9]{7}$' then
      v_phone := '+' || v_digits;
      v_alt := '+55' || substring(v_digits from 3 for 2) || substring(v_digits from 6);
    end if;
    v_canon := public.fn_telefone_canonico(v_phone);
  end if;

  if v_lid is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and wa_lid = v_lid and is_merged_into is null
       and not coalesce(is_anonymized, false)
     limit 1;
    if v_id is null then
      select t.contact_id, t.id into v_id, v_extra
        from public.contact_phones t
        join public.contacts c on c.id = t.contact_id and c.organization_id = t.organization_id
       where t.organization_id = p_org and t.wa_lid = v_lid and c.is_merged_into is null
         and not coalesce(c.is_anonymized, false)
       limit 1;
    end if;
  end if;

  if v_id is null and v_phone is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and is_merged_into is null
       and not coalesce(is_anonymized, false)
       and phone_number in (v_phone, v_alt)
     order by case when phone_number = v_phone then 0 else 1 end
     limit 1;
  end if;

  if v_id is null and v_canon is not null then
    select t.contact_id, t.id into v_id, v_extra
      from public.contact_phones t
      join public.contacts c on c.id = t.contact_id and c.organization_id = t.organization_id
     where t.organization_id = p_org and t.phone_number = v_canon and c.is_merged_into is null
       and not coalesce(c.is_anonymized, false)
     limit 1;
  end if;

  -- Achada pelo `lid` do principal, com um número que já é extra DESTA ficha:
  -- é o extra falando, não um principal novo.
  if v_id is not null and v_extra is null and v_canon is not null then
    select t.id into v_extra from public.contact_phones t
     where t.organization_id = p_org and t.contact_id = v_id and t.phone_number = v_canon;
  end if;

  if v_extra is not null then
    -- O `lid` de quem escreveu fica com o extra, se ainda não é de ninguém.
    update public.contact_phones t set
      wa_lid = case
        when t.wa_lid is null and v_lid is not null
         and not exists (select 1 from public.contacts c
                          where c.organization_id = p_org and c.is_merged_into is null and c.wa_lid = v_lid)
         and not exists (select 1 from public.contact_phones o
                          where o.organization_id = p_org and o.wa_lid = v_lid)
        then v_lid else t.wa_lid end,
      whatsapp = case when v_canon is not null and t.phone_number = v_canon then 'sim' else t.whatsapp end
     where t.id = v_extra and t.organization_id = p_org;

    update public.contacts set
      display_name = coalesce(display_name, nullif(p_notify, '')),
      updated_at = now()
    where id = v_id and organization_id = p_org
      and not coalesce(is_anonymized, false);
    if found then
      return v_id;
    end if;
    -- (9846) A ficha foi anonimizada enquanto esta mensagem esperava a linha:
    -- ela não volta a receber número nem mensagem, e o contato nasce de novo
    -- abaixo (e herda a recusa, se havia).
    v_id := null;
    v_extra := null;
  end if;

  if v_id is not null and v_phone is not null and (
    exists (
      select 1 from public.contacts
       where organization_id = p_org and phone_number = v_phone
         and is_merged_into is null and id <> v_id
    ) or exists (
      select 1 from public.contact_phones t
       where t.organization_id = p_org and t.phone_number = v_canon and t.contact_id <> v_id
    )
  ) then
    v_conflito := v_phone;
    v_phone := null;
  end if;

  if v_id is not null then
    -- (#3315) O estado ANTES da gravação decide se houve TRANSIÇÃO de vazio
    -- para preenchido. `phone_number = v_alt` não é transição — é a promoção da
    -- grafia de 12 para a canônica de 13, do MESMO número que já estava na
    -- ficha, e não "um contato ganhou telefone".
    --
    -- A primeira leitura vai SEM `for update`: travar aqui reintroduziria, em
    -- toda mensagem, exatamente a fila que esta migration tira (issue #5219).
    -- Ficha que já tem telefone não volta a ficar vazia por esta função, então
    -- a leitura sem trava basta para decidir que NÃO há transição.
    select phone_number into v_telefone_antes
      from public.contacts where id = v_id;

    -- (#3315) Só quando PODE haver transição — o payload traz telefone e a
    -- ficha parece vazia — a leitura se repete com a linha travada. Sem isso,
    -- dois escritores na mesma ficha vazia (a agenda do celular, o histórico,
    -- Meta ou Zernio, ou um chat `@lid` e um `@c.us` da mesma pessoa, que não
    -- dividem a fila da conversa) liam os dois "vazio": o primeiro gravava e
    -- emitia, e o UPDATE do segundo, reavaliado na versão nova, passava pela
    -- guarda com outro `notify_name`/`waha_chat_id`/`waha_lid` e emitia de
    -- novo. Esta releitura espera o primeiro terminar e enxerga o telefone já
    -- gravado. Não é o caminho da rajada: acontece uma vez por ficha.
    if v_phone is not null and v_telefone_antes is null then
      select phone_number into v_telefone_antes
        from public.contacts where id = v_id for update;
    end if;

    -- (9846) O `lid` desta mensagem está confirmado quando a ficha foi achada
    -- também pelo número: aí o par número e `lid` veio do WhatsApp, e não só
    -- do `lid` que a ficha já tinha (que a tela pode ter posto). A guarda da
    -- recusa só aceita o `lid` com esta chave, local à transação.
    v_lid_confirmado := case
      when v_lid is not null and v_phone is not null and v_telefone_antes in (v_phone, v_alt) then v_lid end;
    perform set_config('deskcomm.lid_confirmado_pela_ingestao', coalesce(v_lid_confirmado, ''), true);

    update public.contacts set
      -- Promove 12→13 quando é a MESMA pessoa e o canônico está livre.
      -- Outro número (pessoa diferente) continua intocável.
      phone_number = case
        when v_phone is not null and (phone_number is null or phone_number = v_alt) then v_phone
        else phone_number
      end,
      phone_whatsapp = case
        when v_phone is not null and (phone_number is null or phone_number in (v_phone, v_alt)) then 'sim'
        else phone_whatsapp
      end,
      display_name = coalesce(display_name, nullif(p_notify, '')),
      source_metadata = source_metadata
        || case when v_lid is not null then jsonb_build_object('waha_lid', v_lid) else '{}'::jsonb end
        || case when p_chat_id is not null then jsonb_build_object('waha_chat_id', p_chat_id) else '{}'::jsonb end
        || case when nullif(p_notify, '') is not null then jsonb_build_object('notify_name', p_notify) else '{}'::jsonb end
        || case when v_conflito is not null then jsonb_build_object('telefone_em_conflito', v_conflito) else '{}'::jsonb end,
      updated_at = now()
    -- A GUARDA DO WHERE é o conserto: sem ela, todo webhook reescrevia a ficha
    -- (versão nova + trava exclusiva de tupla) só para carimbar `updated_at`.
    -- As condições repetem, uma a uma, o que o `set` mudaria — se nenhuma for
    -- verdadeira, o UPDATE casa ZERO linhas e não pega trava nenhuma.
    where id = v_id
      -- (9846) Reconferida depois da espera pela linha: a ficha anonimizada
      -- enquanto esta mensagem esperava não recebe o número de volta.
      and not coalesce(is_anonymized, false)
      and (
           (v_phone is not null and (phone_number is null or phone_number = v_alt))
        or (v_phone is not null and phone_number in (v_phone, v_alt) and phone_whatsapp is distinct from 'sim')
        or (display_name is null and nullif(p_notify, '') is not null)
        or (v_lid is not null and coalesce(source_metadata->>'waha_lid', '') <> v_lid)
        or (p_chat_id is not null and coalesce(source_metadata->>'waha_chat_id', '') <> p_chat_id)
        or (nullif(p_notify, '') is not null and coalesce(source_metadata->>'notify_name', '') <> p_notify)
        or (v_conflito is not null and coalesce(source_metadata->>'telefone_em_conflito', '') <> v_conflito)
        -- (9846) A recusa ainda não tem o `lid` confirmado desta mensagem.
        or (v_lid_confirmado is not null and public.fn_recusou_atendimento_automatizado(consent)
            and not coalesce(consent #>> '{automated_service,declined_wa_lid}' = v_lid_confirmado
                             or (consent #> '{automated_service,declined_extra_lids}') ? v_lid_confirmado, false))
      );
    -- `found` é do UPDATE: guardado antes do `perform`, que o sobrescreveria.
    v_gravou := found;
    perform set_config('deskcomm.lid_confirmado_pela_ingestao', '', true);

    -- (#3315) `contact.phone_added` sai da MESMA transação da gravação, e só
    -- quando ELA preencheu a ficha que estava vazia — a regra que este gatilho
    -- dispara lê o contato para decidir, e a guarda `no_phone` mata com
    -- `no_phone` quem chega sem número. Emitir antes da gravação entregaria à
    -- regra um contato ainda vazio — e o defeito é MUDO.
    --
    -- `found` confirma a transição: com a guarda, a gravação pode casar zero
    -- linhas, e aí não houve ganho nenhum de telefone.
    --
    -- Sem disparo em dobro: emitiu aqui, o `update` de `lib/channels/zernio/ingest.ts`
    -- (que exige `phone_number is null`) já não casa linha nenhuma e não emite.
    if v_gravou and v_phone is not null and v_telefone_antes is null then
      perform public.emit_event(
        'contact.phone_added', 'contact', v_id,
        jsonb_build_object('phone_number', v_phone), '{}'::jsonb, p_org);
    end if;

    if v_gravou then
      return v_id;
    end if;
    -- (9846) Nada a gravar: a guarda do `where` casou zero linhas sem travar.
    -- Anonimizada (já confirmada), o contato nasce de novo abaixo. Com alguém
    -- alterando a ficha agora (`xmax` na versão visível: a anonimização em
    -- curso, por exemplo), a leitura travada espera e reconfere. Sem ninguém, a
    -- leitura fica sem trava: travar sempre gravava a cada mensagem repetida
    -- (medido: 0,11 ms → 1,0 ms por mensagem).
    select coalesce(c.is_anonymized, false), c.xmax::text <> '0'
      into v_anonimizada, v_em_alteracao
      from public.contacts c where c.id = v_id;
    if not v_anonimizada and v_em_alteracao then
      perform 1 from public.contacts c
       where c.id = v_id and not coalesce(c.is_anonymized, false)
         for share;
      v_anonimizada := not found;
    end if;
    if not v_anonimizada then
      return v_id;
    end if;
    v_id := null;
  end if;

  -- (9611) A tag de contato novo da organização (doc 436, opção B): só a ficha
  -- que NASCE aqui a recebe, e só se a organização ligou a opção. Desligada
  -- (chave ausente, vazia ou que não é texto) a ficha nasce sem tag, como
  -- sempre. Mesma régua de `normalizarTag` (lib/contacts/tag-normalizada.ts):
  -- aparada, minúscula, até 40.
  select case when jsonb_typeof(o.settings #> '{crm,tag_de_contato_novo}') = 'string'
           then nullif(left(lower(btrim(o.settings #>> '{crm,tag_de_contato_novo}')), 40), '')
         end
    into v_tag
    from public.organizations o where o.id = p_org;

  -- (9846) Ficha que nasce: o `lid` é o de quem escreveu.
  perform set_config('deskcomm.lid_confirmado_pela_ingestao', coalesce(v_lid, ''), true);
  begin
    insert into public.contacts (organization_id, phone_number, phone_whatsapp, source, consent, tags, source_metadata, display_name)
    values (p_org, v_phone, case when v_phone is not null then 'sim' end, 'whatsapp', '{}'::jsonb,
      case when v_tag is null then '{}'::text[] else array[v_tag] end,
      case when v_lid is not null
        then jsonb_build_object('waha_lid', v_lid, 'waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, ''))
        else jsonb_build_object('waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, '')) end,
      nullif(p_notify, ''))
    returning id into v_id;
    perform set_config('deskcomm.lid_confirmado_pela_ingestao', '', true);
    return v_id;
  exception when unique_violation then
    perform set_config('deskcomm.lid_confirmado_pela_ingestao', '', true);
    -- A corrida perdida: quem ganhou pode ter gravado o número como principal
    -- OU como extra (a regra "um número, uma ficha" também levanta 23505).
    select id into v_id from public.contacts
     where organization_id = p_org and is_merged_into is null
       and not coalesce(is_anonymized, false)
       and (
         (v_phone is not null and phone_number = v_phone)
         or (v_alt is not null and phone_number = v_alt)
         or (v_lid is not null and wa_lid = v_lid)
       )
     order by case when phone_number = v_phone then 0 else 1 end
     limit 1;
    if v_id is null then
      select t.contact_id into v_id
        from public.contact_phones t
        join public.contacts c on c.id = t.contact_id and c.organization_id = t.organization_id
       where t.organization_id = p_org and c.is_merged_into is null
         and not coalesce(c.is_anonymized, false)
         and ((v_canon is not null and t.phone_number = v_canon)
              or (v_lid is not null and t.wa_lid = v_lid))
       limit 1;
    end if;
    return v_id;
  end;
end; $$;

revoke all on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) from public;
revoke execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) from anon, authenticated;
grant execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) to service_role;

notify pgrst, 'reload schema';
