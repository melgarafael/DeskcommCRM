-- manifest: **Desfazer uma importação (A24).** `import_batches` ganha `undone_at` e `undone_by` (quando e por quem o lote foi desfeito), e duas funções só do `service_role`: `fn_importacao_desfazer(org, lote, ator, apagar)` faz a prévia e o desfazer numa transação só (trava o lote, trava as fichas e confere o uso na mesma instrução do DELETE) e `fn_importacao_uso_por_fk` monta a conferência de uso a partir das chaves estrangeiras do catálogo. Nenhuma política nem dado existente muda.
--
-- Quem chama é a rota `/api/v1/imports/[id]/undo` (só administrador, pela sessão), com a org
-- da sessão. "Teve uso" = qualquer linha em tabela com FK para o registro (lida do catálogo,
-- então FK nova e tabela de módulo entram sozinhas), `crm_lead_links` com `target_kind =
-- 'contact'`, ou `import_rows` de OUTRO lote.
alter table public.import_batches add column if not exists undone_at timestamptz;
alter table public.import_batches add column if not exists undone_by uuid references auth.users(id) on delete set null;

-- O uso de um registro, lido do CATÁLOGO: um `exists` por chave estrangeira que aponta para
-- `p_alvo(id)` (inclusive FK composta `(organization_id, x_id)`), menos os pares `tabela.coluna`
-- de `p_excluir`. Completo por construção: FK nova para `contacts` entra sozinha, inclusive a de
-- módulo, que só existe depois de instalado. `import_rows` só conta a linha de OUTRO lote ($1).
create or replace function public.fn_importacao_uso_por_fk(p_alvo regclass, p_ref text, p_excluir text[])
returns text
language sql
stable
set search_path = ''
as $f$
  select coalesce(string_agg(
           format('exists (select 1 from %I.%I x where x.%I = %s%s)',
                  n.nspname, cl.relname, a.attname, p_ref,
                  case when n.nspname = 'public' and cl.relname = 'import_rows' then ' and x.batch_id <> $1' else '' end),
           ' or ' order by n.nspname, cl.relname, a.attname), 'false')
    from pg_catalog.pg_constraint k
    join pg_catalog.pg_class cl on cl.oid = k.conrelid
    join pg_catalog.pg_namespace n on n.oid = cl.relnamespace
    cross join lateral unnest(k.conkey, k.confkey) as u(col, fcol)
    join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.col
    join pg_catalog.pg_attribute fa on fa.attrelid = k.confrelid and fa.attnum = u.fcol
   where k.contype = 'f'
     and k.confrelid = p_alvo
     and fa.attname = 'id'
     and not (cl.relname || '.' || a.attname = any (p_excluir))
$f$;
revoke execute on function public.fn_importacao_uso_por_fk(regclass, text, text[]) from public, anon, authenticated;
grant execute on function public.fn_importacao_uso_por_fk(regclass, text, text[]) to service_role;

-- Desfazer uma importação numa transação só. `p_apagar = false` é a PRÉVIA (mesma régua, nada
-- muda); `true` apaga. A org vem da sessão, na rota; esta função não decide quem pode.
--  1. Trava o lote (`undone_at is null` → marcado): dois pedidos ao mesmo tempo, só um apaga.
--  2. Trava as fichas do lote (`for update`): quem grava uma linha nova apontando para elas
--     espera; a instrução seguinte já enxerga o que entrou. E o DELETE confere o uso de novo.
--  3. Contatos, pessoas e empresas, nessa ordem, cada um só se nasceu no lote e não teve uso.
-- Devolve os ids REALMENTE apagados e o que ficou, com o motivo.
create or replace function public.fn_importacao_desfazer(p_org uuid, p_lote uuid, p_ator uuid, p_apagar boolean)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $f$
declare
  v_lote public.import_batches%rowtype;
  v_inicio timestamptz;
  v_corte timestamptz;
  v_uso text;
  v_avaliados jsonb;
  v_contatos uuid[];
  v_pessoas uuid[];
  v_empresas uuid[];
  v_mantidos jsonb := '[]'::jsonb;
begin
  if p_apagar then
    update public.import_batches b set undone_at = now(), undone_by = p_ator
     where b.organization_id = p_org and b.id = p_lote and b.undone_at is null
       and b.status = 'completed' and b.completed_at is not null
    returning * into v_lote;
  else
    select * into v_lote from public.import_batches b
     where b.organization_id = p_org and b.id = p_lote and b.undone_at is null
       and b.status = 'completed' and b.completed_at is not null;
  end if;
  if not found then
    select * into v_lote from public.import_batches b where b.organization_id = p_org and b.id = p_lote;
    return jsonb_build_object('erro', case
      when not found then 'nao_encontrado'
      when v_lote.undone_at is not null then 'ja_desfeito'
      else 'em_andamento' end);
  end if;
  -- Folga de 60 s nas duas pontas: o enriquecimento e os gatilhos gravam logo depois do lote.
  v_inicio := v_lote.created_at - interval '60 seconds';
  v_corte := v_lote.completed_at + interval '60 seconds';

  -- ── Contatos ($1 lote, $2 corte, $3 org, $4 ids) ──
  if p_apagar then
    perform 1 from public.contacts c
     where c.organization_id = p_org
       and c.id in (select r.contact_id from public.import_rows r where r.organization_id = p_org and r.batch_id = p_lote)
     for update of c;
  end if;
  v_uso := public.fn_importacao_uso_por_fk('public.contacts'::regclass, 'c.id', '{}'::text[])
    || ' or exists (select 1 from public.crm_lead_links x where x.target_kind = ''contact'' and x.target_id = c.id)';
  execute format($q$
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'motivo', case
             when not (c.source = 'import_csv' and c.source_metadata ->> 'import_batch_id' = $1::text) then 'ja_existia'
             when %s then 'tem_atividade'
             when c.updated_at > $2 then 'editado_depois' end)), '[]'::jsonb)
      from public.contacts c
     where c.organization_id = $3
       and c.id in (select r.contact_id from public.import_rows r where r.organization_id = $3 and r.batch_id = $1)
  $q$, v_uso) into v_avaliados using p_lote, v_corte, p_org;
  select coalesce(array_agg((e ->> 'id')::uuid), '{}') into v_contatos
    from jsonb_array_elements(v_avaliados) e where e ->> 'motivo' is null;
  select v_mantidos || coalesce(jsonb_agg(jsonb_build_object('tipo', 'contato', 'id', e ->> 'id', 'motivo', e ->> 'motivo')), '[]'::jsonb)
    into v_mantidos from jsonb_array_elements(v_avaliados) e where e ->> 'motivo' is not null;
  if p_apagar then
    execute format($q$
      with d as (
        delete from public.contacts c
         where c.organization_id = $3 and c.id = any($4)
           and c.source = 'import_csv' and c.source_metadata ->> 'import_batch_id' = $1::text
           and c.updated_at <= $2
           and not (%s)
        returning c.id)
      select coalesce(array_agg(d.id), '{}') from d
    $q$, v_uso) into v_contatos using p_lote, v_corte, p_org, v_contatos;
  end if;

  -- ── Pessoas ($1 lote, $2 corte, $3 org, $4 ids, $5 início, $6 autor, $7 contatos que saem) ──
  if p_apagar then
    perform 1 from public.people p
     where p.organization_id = p_org
       and p.id in (select r.person_id from public.import_rows r where r.organization_id = p_org and r.batch_id = p_lote)
     for update of p;
  end if;
  v_uso := public.fn_importacao_uso_por_fk('public.people'::regclass, 'p.id',
    array['contacts.person_id', 'company_people.person_id']);
  execute format($q$
    select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'motivo', case
             when not (p.created_at between $5 and $2 and p.created_by is not distinct from $6) then 'ja_existia'
             when exists (select 1 from public.contacts x where x.person_id = p.id and not (x.id = any($7))) then 'tem_contato'
             when exists (select 1 from public.company_people x where x.person_id = p.id and x.created_at > $2) then 'vinculo_novo'
             when %s then 'tem_atividade'
             when p.updated_at > $2 then 'editado_depois' end)), '[]'::jsonb)
      from public.people p
     where p.organization_id = $3
       and p.id in (select r.person_id from public.import_rows r where r.organization_id = $3 and r.batch_id = $1)
  $q$, v_uso) into v_avaliados using p_lote, v_corte, p_org, null::uuid[], v_inicio, v_lote.created_by, v_contatos;
  select coalesce(array_agg((e ->> 'id')::uuid), '{}') into v_pessoas
    from jsonb_array_elements(v_avaliados) e where e ->> 'motivo' is null;
  select v_mantidos || coalesce(jsonb_agg(jsonb_build_object('tipo', 'pessoa', 'id', e ->> 'id', 'motivo', e ->> 'motivo')), '[]'::jsonb)
    into v_mantidos from jsonb_array_elements(v_avaliados) e where e ->> 'motivo' is not null;
  if p_apagar then
    execute format($q$
      with d as (
        delete from public.people p
         where p.organization_id = $3 and p.id = any($4)
           and p.created_at between $5 and $2 and p.created_by is not distinct from $6
           and not exists (select 1 from public.contacts x where x.person_id = p.id and not (x.id = any($7)))
           and not exists (select 1 from public.company_people x where x.person_id = p.id and x.created_at > $2)
           and p.updated_at <= $2
           and not (%s)
        returning p.id)
      select coalesce(array_agg(d.id), '{}') from d
    $q$, v_uso) into v_pessoas using p_lote, v_corte, p_org, v_pessoas, v_inicio, v_lote.created_by, v_contatos;
  end if;

  -- ── Empresas ($1 lote, $2 corte, $3 org, $4 ids, $5 início, $6 autor, $7 contatos, $8 pessoas que saem) ──
  if p_apagar then
    perform 1 from public.companies e
     where e.organization_id = p_org
       and e.id in (select r.company_id from public.import_rows r where r.organization_id = p_org and r.batch_id = p_lote)
     for update of e;
  end if;
  v_uso := public.fn_importacao_uso_por_fk('public.companies'::regclass, 'e.id',
    array['contacts.company_id', 'company_people.company_id']);
  execute format($q$
    select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'motivo', case
             when not (e.created_at between $5 and $2 and e.created_by is not distinct from $6) then 'ja_existia'
             when exists (select 1 from public.company_people x where x.company_id = e.id and not (x.person_id = any($8))) then 'tem_pessoa'
             when exists (select 1 from public.contacts x where x.company_id = e.id and not (x.id = any($7))) then 'tem_contato'
             when %s then 'tem_atividade' end)), '[]'::jsonb)
      from public.companies e
     where e.organization_id = $3
       and e.id in (select r.company_id from public.import_rows r where r.organization_id = $3 and r.batch_id = $1)
  $q$, v_uso) into v_avaliados using p_lote, v_corte, p_org, null::uuid[], v_inicio, v_lote.created_by, v_contatos, v_pessoas;
  select coalesce(array_agg((e ->> 'id')::uuid), '{}') into v_empresas
    from jsonb_array_elements(v_avaliados) e where e ->> 'motivo' is null;
  select v_mantidos || coalesce(jsonb_agg(jsonb_build_object('tipo', 'empresa', 'id', e ->> 'id', 'motivo', e ->> 'motivo')), '[]'::jsonb)
    into v_mantidos from jsonb_array_elements(v_avaliados) e where e ->> 'motivo' is not null;
  if p_apagar then
    execute format($q$
      with d as (
        delete from public.companies e
         where e.organization_id = $3 and e.id = any($4)
           and e.created_at between $5 and $2 and e.created_by is not distinct from $6
           and not exists (select 1 from public.company_people x where x.company_id = e.id and not (x.person_id = any($8)))
           and not exists (select 1 from public.contacts x where x.company_id = e.id and not (x.id = any($7)))
           and not (%s)
        returning e.id)
      select coalesce(array_agg(d.id), '{}') from d
    $q$, v_uso) into v_empresas using p_lote, v_corte, p_org, v_empresas, v_inicio, v_lote.created_by, v_contatos, v_pessoas;
  end if;

  return jsonb_build_object('contatos', to_jsonb(v_contatos), 'pessoas', to_jsonb(v_pessoas),
                            'empresas', to_jsonb(v_empresas), 'mantidos', v_mantidos);
end;
$f$;
revoke execute on function public.fn_importacao_desfazer(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.fn_importacao_desfazer(uuid, uuid, uuid, boolean) to service_role;
