-- manifest: Os três tipos de agendamento de fábrica saem no idioma da empresa e acompanham a troca de idioma enquanto ninguém os renomeou; nasciam sempre em português.
--
-- Não renomeia o que já existe: empresa que já tem os nomes em português os
-- recebe no próprio idioma quando o idioma da empresa mudar, ou os renomeia pela tela.

-- O nome de fábrica de cada tipo, no idioma da empresa. Vive no banco porque o
-- gatilho dispara no INSERT da organização, antes de qualquer código da aplicação.
-- Idioma sem linha cai no português, que é a base do produto.
create or replace function public.fn_nome_do_tipo_semeado(p_slug text, p_locale text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(
    (select n.nome from (values
      ('uk',    'consulta',    'Консультація'),
      ('uk',    'reuniao',     'Зустріч'),
      ('uk',    'atendimento', 'Прийом'),
      ('es',    'consulta',    'Consulta'),
      ('es',    'reuniao',     'Reunión'),
      ('es',    'atendimento', 'Atención'),
      ('en',    'consulta',    'Consultation'),
      ('en',    'reuniao',     'Meeting'),
      ('en',    'atendimento', 'Appointment'),
      ('fr',    'consulta',    'Consultation'),
      ('fr',    'reuniao',     'Réunion'),
      ('fr',    'atendimento', 'Rendez-vous'),
      ('tr',    'consulta',    'Danışma'),
      ('tr',    'reuniao',     'Toplantı'),
      ('tr',    'atendimento', 'Randevu'),
      ('zh-CN', 'consulta',    '咨询'),
      ('zh-CN', 'reuniao',     '会议'),
      ('zh-CN', 'atendimento', '预约')
    ) as n(locale, slug, nome) where n.locale = p_locale and n.slug = p_slug),
    case p_slug
      when 'consulta' then 'Consulta'
      when 'reuniao' then 'Reunião'
      when 'atendimento' then 'Atendimento'
    end);
$$;
revoke execute on function public.fn_nome_do_tipo_semeado(text, text) from public, anon, authenticated;
grant  execute on function public.fn_nome_do_tipo_semeado(text, text) to service_role;

create or replace function public.fn_semear_tipos_de_agendamento(p_organization_id uuid)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_criados integer := 0;
  v_locale text := (select o.locale from public.organizations o where o.id = p_organization_id);
  r record;
begin
  for r in
    select * from (values
      ('consulta',    'consulta', 30, 1000::numeric),
      ('reuniao',     'reuniao',  30, 2000::numeric),
      ('atendimento', 'outro',    30, 3000::numeric)
    ) as t(slug, categoria, duracao, posicao)
  loop
    insert into public.calendar_event_types
      (organization_id, name, slug, category, duration_minutes, position)
    values
      (p_organization_id, public.fn_nome_do_tipo_semeado(r.slug, v_locale), r.slug, r.categoria, r.duracao, r.posicao)
    on conflict (organization_id, slug) do nothing;

    if found then
      v_criados := v_criados + 1;
    end if;
  end loop;

  return v_criados;
end;
$$;

-- `create or replace` preserva os grants; repetidos para a migration valer sozinha.
revoke execute on function public.fn_semear_tipos_de_agendamento(uuid) from public, anon, authenticated;
grant  execute on function public.fn_semear_tipos_de_agendamento(uuid) to service_role;

-- A empresa criada pelo painel nasce em pt-BR e recebe o idioma depois. Só troca
-- o nome que ainda é o de fábrica: o que alguém escreveu fica. O slug não muda.
-- `security definer`: quem muda o idioma da empresa não precisa poder editar a agenda.
create or replace function public.fn_traduzir_tipos_semeados()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.calendar_event_types t
     set name = public.fn_nome_do_tipo_semeado(t.slug, new.locale)
   where t.organization_id = new.id
     and t.slug in ('consulta', 'reuniao', 'atendimento')
     and t.name in (public.fn_nome_do_tipo_semeado(t.slug, old.locale),
                    public.fn_nome_do_tipo_semeado(t.slug, 'pt-BR'))
     and t.name is distinct from public.fn_nome_do_tipo_semeado(t.slug, new.locale);
  return new;
end;
$$;
revoke execute on function public.fn_traduzir_tipos_semeados() from public, anon, authenticated;

drop trigger if exists trg_traduzir_tipos_semeados on public.organizations;
create trigger trg_traduzir_tipos_semeados
  after update of locale on public.organizations
  for each row
  when (old.locale is distinct from new.locale)
  execute function public.fn_traduzir_tipos_semeados();

notify pgrst, 'reload schema';
