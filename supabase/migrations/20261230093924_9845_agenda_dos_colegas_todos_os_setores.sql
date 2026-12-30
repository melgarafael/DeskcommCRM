-- A AGENDA DOS COLEGAS CONSIDERA TODOS OS SETORES DA PESSOA.
-- manifest: No modo por setor da agenda dos colegas (#5304), quem está em mais de um setor passa a ser julgado por TODOS eles (#6434): `fn_regra_dos_colegas_na_agenda` devolve também `setores_do_ator` (`[]` quando não há) e `setor` ganha ordem fixa; `fn_colegas_podem_mexer_na_agenda` decide por interseção com os setores escolhidos. Antes, valia um vínculo qualquer dos que a pessoa tinha. Espelho no baseline.
--
-- ─── POR QUÊ ───────────────────────────────────────────────────────────────
--
-- A 9650 nasceu contando com UM setor por pessoa. Desde a 9062 a chave de
-- `attendant_sector_members` é `(organization_id, user_id, sector_id)`, então a
-- pessoa pode estar em vários — e o `select sector_id into v_setor`, sem ordem,
-- ficava com a primeira linha que o Postgres devolvesse. Quem estava na Central
-- (liberada) e no Comercial (não) era liberado ou recusado por acaso.
--
-- A tela promete "está em um dos setores escolhidos": é interseção. Como as
-- policies de `calendar_appointments` e `crm_tasks` e os núcleos chamam a função
-- booleana, todos passam a responder igual sem trocar de DDL.
--
-- `setor` continua na resposta, para quem já o lê, com a ordem fixa pelo id.
-- `todos`, `ninguem` e quem tem um setor só ficam como estavam. Assinatura,
-- `security definer`, `search_path` e grants não mudam; nenhum dado é reescrito.
--
-- Diagnóstico e plano: @lx3133584 (#6434).
--
-- Idempotente (`create or replace`); o mesmo bloco está em `supabase/baseline.sql`.

create or replace function public.fn_regra_dos_colegas_na_agenda(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare v jsonb; v_setores_do_ator jsonb;
begin
 -- A organização do argumento é conferida contra a de quem chama (0149): sem
 -- isto, um usuário do tenant A leria a regra do tenant B. Sessão de serviço
 -- (auth.uid() nulo: rota interna, worker) segue passando.
 if auth.uid() is not null and not public.fn_role_at_least(p_org,'viewer') then
  raise exception 'caller_not_authorized_for_org' using errcode='42501';
 end if;
 select o.settings->'colegas_podem_mexer_na_agenda' into v
   from public.organizations o where o.id = p_org;
 -- TODOS os setores de quem pede, só os desta organização (#6434).
 select coalesce(jsonb_agg(m.sector_id order by m.sector_id),'[]'::jsonb) into v_setores_do_ator
   from public.attendant_sector_members m
  where m.organization_id = p_org and m.user_id = auth.uid();
 return jsonb_build_object(
   'modo',
   case
     when v is null then 'todos'
     when jsonb_typeof(v) = 'boolean' then case when v = 'false'::jsonb then 'ninguem' else 'todos' end
     when jsonb_typeof(v) <> 'object' then 'todos'
     when v->>'modo' in ('todos','ninguem','setores') then v->>'modo'
     else 'todos'
   end,
   'setores',
   case
     when jsonb_typeof(v) = 'object' and v->>'modo' = 'setores' and jsonb_typeof(v->'setores') = 'array'
       then v->'setores'
     else '[]'::jsonb
   end,
   -- Compatibilidade: um setor só, sempre o mesmo. Quem decide usa a lista.
   'setor', v_setores_do_ator->0,
   'setores_do_ator', v_setores_do_ator
 );
end; $$;

revoke all on function public.fn_regra_dos_colegas_na_agenda(uuid) from public,anon;
grant execute on function public.fn_regra_dos_colegas_na_agenda(uuid) to authenticated,service_role;

comment on function public.fn_regra_dos_colegas_na_agenda(uuid) is
  'A regra de "Atendentes podem mexer na agenda dos colegas" (#978) com a terceira posição por SETOR (#5304): {modo: todos|ninguem|setores, setores: [uuid], setores_do_ator: [uuid] de quem pede nesta organização, setor: o primeiro deles, por compatibilidade}. Ausente ou lixo = todos; só o booleano false explícito desliga; {"modo":"setores"} exige que o chamador esteja em pelo menos um dos setores (#6434).';

create or replace function public.fn_colegas_podem_mexer_na_agenda(p_org uuid)
returns boolean language plpgsql stable security definer set search_path=public as $$
declare v_regra jsonb; v_modo text;
begin
 -- Quem não é da organização não passa — e a resposta é `false`, nunca exceção:
 -- esta função é avaliada dentro das policies de SELECT, e lançar ali derrubaria
 -- a leitura inteira em vez de só esconder a linha (9654).
 if auth.uid() is not null and not public.fn_role_at_least(p_org,'viewer') then
  return false;
 end if;
 v_regra := public.fn_regra_dos_colegas_na_agenda(p_org);
 v_modo := v_regra->>'modo';
 if v_modo = 'todos' then return true; end if;
 if v_modo <> 'setores' then return false; end if;
 -- Basta UM setor da pessoa estar entre os escolhidos. Sem setor a lista é
 -- vazia e a interseção também: fica como com a opção desligada.
 return (v_regra->'setores') ?| array(select jsonb_array_elements_text(v_regra->'setores_do_ator'));
end; $$;

revoke all on function public.fn_colegas_podem_mexer_na_agenda(uuid) from public,anon;
grant execute on function public.fn_colegas_podem_mexer_na_agenda(uuid) to authenticated,service_role;

comment on function public.fn_colegas_podem_mexer_na_agenda(uuid) is
  'A opção "Atendentes podem mexer na agenda dos colegas" (#978) nesta organização, respondida POR CHAMADOR desde a #5304: ausente ou true = todos; false = ninguém; {"modo":"setores","setores":[ids]} = quem está em pelo menos um dos setores, considerando todos os da pessoa (#6434). As policies de calendar_appointments e crm_tasks e os núcleos leem esta função. Nunca lança: para quem não é membro da organização devolve false (migration 9654).';

notify pgrst, 'reload schema';
