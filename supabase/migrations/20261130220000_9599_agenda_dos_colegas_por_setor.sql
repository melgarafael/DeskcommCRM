-- manifest: A agenda dos colegas ganha a TERCEIRA opção — liberada só para os setores escolhidos (#5304). `settings.colegas_podem_mexer_na_agenda` passa a aceitar `{"modo":"setores","setores":[ids]}` ao lado do booleano de sempre (ausente = todos, `false` = ninguém); `fn_regra_dos_colegas_na_agenda` devolve a regra e o setor de quem pede, `fn_colegas_podem_mexer_na_agenda` — a régua única das policies de `calendar_appointments`/`crm_tasks` e dos núcleos — responde por CHAMADOR no modo por setor, e `fn_definir_regra_dos_colegas_na_agenda` grava os três modos (o booleano antigo continua valendo e delega). Espelho no baseline.
--
-- ─── O DEFEITO ─────────────────────────────────────────────────────────────
--
-- A opção da #978 é tudo ou nada: `fn_colegas_podem_mexer_na_agenda(p_org)` lê
-- `settings.colegas_podem_mexer_na_agenda` e responde por ORGANIZAÇÃO, sem
-- saber quem está pedindo. Numa oficina com central de agendamento (2 pessoas
-- marcam, 3 consultores atendem, 3 vendedores trabalham no funil) não há
-- posição que sirva: ligada, os vendedores também mexem na agenda dos
-- consultores; desligada, a central não marca para ninguém. A saída de hoje é
-- promover a central a Gerente, que dá muito mais que a agenda.
--
-- ─── A TERCEIRA POSIÇÃO, SEM MEXER NAS DUAS ────────────────────────────────
--
-- O valor da chave ganha uma forma nova, e o booleano continua valendo byte a
-- byte:
--
--   ausente / `true`                          todos    (o padrão de sempre)
--   `false`                                   ninguém
--   {"modo":"setores","setores":["<uuid>"]}   só quem está num dos setores
--
-- O modo por setor usa os setores de Equipe → Atendimento
-- (`attendant_sector_members`, migration 0801). Cada pessoa tem UM setor — a PK
-- é `(organization_id, user_id)` —, então a pergunta é de um id só, e quem não
-- tem setor fica de fora.
--
-- ⚠️ A LEITURA TAMBÉM MUDA, e é o pedido: as policies `calendar_appointments_select`
-- e `crm_tasks_select` usam a MESMA função, então quem está fora do setor deixa
-- de ver a agenda alheia, inclusive por chamada direta à API (a RLS é o que
-- filtra a listagem, que roda no client da sessão). Dentro do setor, a pessoa
-- vê e mexe em tudo, como na opção ligada.
--
-- ⚠️ AS TAREFAS ACOMPANHAM. A opção sempre governou agenda E tarefas (as duas
-- policies leem a mesma função, e a tela diz isso desde a 0680). Separar as
-- duas é decisão de produto maior, declarada em aberto no fio da #5304 — aqui
-- NÃO se separa, para não criar uma segunda régua que ninguém pediu.
--
-- ⚠️ NADA DE DADO É REESCRITO. A regra é lida no ato; quem já instalou não tem
-- linha de `organizations` tocada por esta migration.

-- ---- a regra, para a tela e para a rota ----
-- Devolve o modo, os setores escolhidos e o setor de QUEM PEDE. Uma ida ao banco
-- responde as três coisas: separar em duas chamadas abriria a janela clássica em
-- que a tela mostra um modo e a rota aplica outro.
create or replace function public.fn_regra_dos_colegas_na_agenda(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare v jsonb; v_setor uuid;
begin
 -- A ORGANIZAÇÃO DO ARGUMENTO É CONFERIDA CONTRA A DE QUEM CHAMA (0149). Sem
 -- esta linha, um usuário do tenant A chamaria com o id do tenant B e leria a
 -- regra dele — inclusive o próprio setor, que é dado de gente. Sessão de
 -- serviço (auth.uid() nulo: rota interna, worker) segue passando; é a mesma
 -- guarda de `emit_event` e `retrieve_top_k_chunks`.
 if auth.uid() is not null and not public.fn_role_at_least(p_org,'viewer') then
  raise exception 'caller_not_authorized_for_org' using errcode='42501';
 end if;
 -- plpgsql, e não sql, pelo mesmo motivo da 0801: no baseline
 -- `attendant_sector_members` só nasce no apêndice, e o corpo de uma função
 -- `language sql` é resolvido na criação — na ordem do baseline ela não existiria.
 select o.settings->'colegas_podem_mexer_na_agenda' into v
   from public.organizations o where o.id = p_org;
 select m.sector_id into v_setor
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
   'setor', v_setor
 );
end; $$;

revoke all on function public.fn_regra_dos_colegas_na_agenda(uuid) from public,anon;
grant execute on function public.fn_regra_dos_colegas_na_agenda(uuid) to authenticated,service_role;

comment on function public.fn_regra_dos_colegas_na_agenda(uuid) is
  'A regra de "Atendentes podem mexer na agenda dos colegas" (#978) com a terceira posição por SETOR (#5304): {modo: todos|ninguem|setores, setores: [uuid], setor: setor de quem pede}. Ausente ou lixo = todos; só o booleano false explícito desliga; {"modo":"setores"} exige que o chamador esteja num dos setores.';

-- ---- a régua única, agora POR CHAMADOR no modo setores ----
-- Assinatura e grants de sempre: as policies, os núcleos e a rota continuam
-- chamando o mesmo nome. O que muda é que `setores` não responde pela
-- organização — responde por quem está pedindo, e é por isso que a regra nova
-- chega de uma vez a todos os caminhos, sem uma segunda cópia.
create or replace function public.fn_colegas_podem_mexer_na_agenda(p_org uuid)
returns boolean language plpgsql stable security definer set search_path=public as $$
declare v_regra jsonb; v_modo text; v_setor uuid;
begin
 v_regra := public.fn_regra_dos_colegas_na_agenda(p_org);
 v_modo := v_regra->>'modo';
 if v_modo = 'todos' then return true; end if;
 if v_modo <> 'setores' then return false; end if;
 v_setor := (v_regra->>'setor')::uuid;
 -- Sem setor não se entra: quem não está em Equipe → Atendimento fica como com
 -- a opção desligada, que é o lado conservador da mesma frase.
 return v_setor is not null and (v_regra->'setores') ? v_setor::text;
end; $$;

revoke all on function public.fn_colegas_podem_mexer_na_agenda(uuid) from public,anon;
grant execute on function public.fn_colegas_podem_mexer_na_agenda(uuid) to authenticated,service_role;

comment on function public.fn_colegas_podem_mexer_na_agenda(uuid) is
  'A opção "Atendentes podem mexer na agenda dos colegas" (#978) nesta organização, respondida POR CHAMADOR desde a #5304: ausente ou true = todos; false = ninguém; {"modo":"setores","setores":[ids]} = só quem está num dos setores. As policies de calendar_appointments e crm_tasks e os núcleos leem esta função.';

-- ---- gravar os três modos ----
-- Um só ponto de escrita, e o booleano antigo delega nele: duas funções que
-- gravam a mesma chave divergiriam no primeiro ajuste (é o mesmo motivo de a
-- régua de leitura ser uma).
create or replace function public.fn_definir_regra_dos_colegas_na_agenda(
  p_org uuid, p_modo text, p_setores uuid[] default '{}'::uuid[])
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_ids uuid[]; v_atuais uuid[]; v_encontrados int; v_atual jsonb;
begin
 if p_modo is null or p_modo not in ('todos','ninguem','setores') then
  raise exception 'agenda_dos_colegas_invalido' using errcode='22023';
 end if;
 if auth.uid() is null
    or not public.fn_role_at_least(p_org,'manager')
    or not public.fn_support_write_allowed(p_org) then
  raise exception 'agenda_dos_colegas_forbidden' using errcode='42501';
 end if;
 if not public.fn_session_mfa_proven() then raise exception 'mfa_required' using errcode='42501'; end if;
 if p_setores is not null and array_position(p_setores,null) is not null then
  raise exception 'agenda_dos_colegas_invalido' using errcode='22023';
 end if;

 if p_modo = 'setores' then
  select coalesce(array_agg(distinct x order by x),'{}'::uuid[]) into v_ids
    from unnest(coalesce(p_setores,'{}'::uuid[])) x;
  -- Sem setor escolhido o modo não quer dizer nada — e gravar vazio viraria
  -- "ninguém" com outro nome, que é uma opção que já existe.
  if cardinality(v_ids) = 0 then raise exception 'agenda_dos_colegas_setor_obrigatorio' using errcode='22023'; end if;
  if cardinality(v_ids) > 50 then raise exception 'agenda_dos_colegas_invalido' using errcode='22023'; end if;
  -- Setor de OUTRA organização (ou apagado) não entra: a tela só oferece os da
  -- casa, mas a função é endpoint e não confia na tela.
  perform 1 from public.attendant_sectors s
    where s.organization_id = p_org and s.id = any(v_ids);
  get diagnostics v_encontrados = row_count;
  if v_encontrados <> cardinality(v_ids) then
   raise exception 'agenda_dos_colegas_setor_invalido' using errcode='22023';
  end if;
 else
  v_ids := '{}'::uuid[];
 end if;

 v_atual := public.fn_regra_dos_colegas_na_agenda(p_org);
 select coalesce(array_agg(distinct (t.value)::uuid order by (t.value)::uuid),'{}'::uuid[]) into v_atuais
   from jsonb_array_elements_text(coalesce(v_atual->'setores','[]'::jsonb)) t;
 if (v_atual->>'modo') = p_modo and v_atuais = v_ids then
  return jsonb_build_object('modo',p_modo,'setores',to_jsonb(v_ids),'ligado',p_modo='todos','mudou',false);
 end if;

 update public.organizations
    set settings = coalesce(settings,'{}'::jsonb) || jsonb_build_object(
      'colegas_podem_mexer_na_agenda',
      case p_modo
        when 'todos' then 'true'::jsonb
        when 'ninguem' then 'false'::jsonb
        else jsonb_build_object('modo','setores','setores',to_jsonb(v_ids))
      end)
  where id = p_org;
 get diagnostics v_encontrados = row_count;
 if v_encontrados = 0 then raise exception 'agenda_dos_colegas_sem_organizacao' using errcode='P0002'; end if;
 return jsonb_build_object('modo',p_modo,'setores',to_jsonb(v_ids),'ligado',p_modo='todos','mudou',true);
end; $$;

revoke all on function public.fn_definir_regra_dos_colegas_na_agenda(uuid,text,uuid[]) from public,anon;
grant execute on function public.fn_definir_regra_dos_colegas_na_agenda(uuid,text,uuid[]) to authenticated,service_role;

comment on function public.fn_definir_regra_dos_colegas_na_agenda(uuid,text,uuid[]) is
  'Grava a regra de "Atendentes podem mexer na agenda dos colegas" nos três modos (#5304): todos, ninguem e setores. Gerente ou acima, suporte de escrita e MFA comprovado; setores validados contra a organização do pedido. Devolve {modo,setores,ligado,mudou}.';

-- ---- o booleano antigo continua valendo ----
-- A tela nova usa a função de três modos; esta fica para qualquer chamador que
-- ainda mande true/false (integrações, testes e a tela antiga em cache).
create or replace function public.fn_definir_colegas_podem_mexer_na_agenda(p_org uuid,p_ligado boolean)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_res jsonb;
begin
 if p_ligado is null then raise exception 'agenda_dos_colegas_invalido' using errcode='22023'; end if;
 -- O PORTÃO DA 0343, DERIVADO DA VERSÃO EM VIGOR — não reescrito da original.
 -- `create or replace` troca o corpo inteiro, e a primeira versão desta
 -- migration deixou cair a linha de MFA que a 0343 tinha posto aqui (o teste
 -- `mfa-nao-some-em-funcao-recriada` pegou). O corpo novo DELEGA para a função
 -- de três modos, que também confere; repetir aqui não é redundância decorativa:
 -- é a definição que vale neste nome, e o portão não pode depender de quem ela
 -- chama hoje. A ordem (papel/suporte antes do MFA) é a da 0343, para a recusa
 -- de quem nem é gerente continuar sendo `forbidden`, e não `mfa_required`.
 if auth.uid() is null
    or not public.fn_role_at_least(p_org,'manager')
    or not public.fn_support_write_allowed(p_org) then
  raise exception 'agenda_dos_colegas_forbidden' using errcode='42501';
 end if;
 if not public.fn_session_mfa_proven() then raise exception 'mfa_required' using errcode='42501'; end if;
 v_res := public.fn_definir_regra_dos_colegas_na_agenda(
   p_org, case when p_ligado then 'todos' else 'ninguem' end, '{}'::uuid[]);
 return jsonb_build_object('ligado',coalesce((v_res->>'ligado')::boolean,false),'mudou',coalesce((v_res->>'mudou')::boolean,false));
end; $$;

revoke all on function public.fn_definir_colegas_podem_mexer_na_agenda(uuid,boolean) from public,anon;
grant execute on function public.fn_definir_colegas_podem_mexer_na_agenda(uuid,boolean) to authenticated,service_role;

comment on function public.fn_definir_colegas_podem_mexer_na_agenda(uuid,boolean) is
  'Liga/desliga "Atendentes podem mexer na agenda dos colegas" (#978) — o booleano de sempre. Delega para fn_definir_regra_dos_colegas_na_agenda (#5304) e devolve {ligado,mudou}; para o modo por setor, use a função de três modos.';

notify pgrst, 'reload schema';
