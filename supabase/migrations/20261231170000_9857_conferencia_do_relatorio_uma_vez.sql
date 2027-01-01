-- manifest: **Gravar o relatório de uma análise não trava mais quando há muitas análises acumuladas.** `fn_trabalhadores_texto_redigido()` calculava as árvores acima da tarefa dentro da consulta, e o Postgres 17 repetia a função a cada linha examinada: com 200 análises e 650 conversas, a gravação passava de 5 minutos. Agora calcula uma vez, antes. O que ela recusa não muda. Idempotente; a definição do `baseline.sql` foi trocada no lugar.

-- 9857: a conferência antes de gravar texto de análise calcula as árvores uma vez só.

create or replace function public.fn_trabalhadores_texto_redigido()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_nova jsonb := to_jsonb(new);
  v_antes jsonb := case tg_op when 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  v_execucao uuid;
  v_tarefa uuid;
  v_confere boolean := false;
  v_acima uuid[];
  v_raizes uuid[];
  v_desde timestamptz[];
begin
  -- Do recibo, só o detalhe é texto: que o efeito aconteceu sempre pode ser registrado.
  if tg_table_name = 'trabalhadores_itens' then
    v_nova := v_nova || jsonb_build_object('recibo', v_nova #> '{recibo,detalhe}');
    v_antes := v_antes || jsonb_build_object('recibo', v_antes #> '{recibo,detalhe}');
  end if;
  if tg_op = 'UPDATE' then
    if not exists (select 1 from unnest(tg_argv) c
                    where v_nova ->> c is not null and v_nova ->> c <> '[redigido]' and v_nova -> c is distinct from v_antes -> c) then
      return new;
    end if;
    if v_antes ->> 'redigido_em' is not null then raise exception 'trabalhadores_tarefa_redigida'; end if;
    -- Por que a gestão ignorou um achado é texto dela, sobre aquele achado: a redação de outro cliente não o impede.
    if tg_table_name = 'trabalhadores_achados' and v_nova -> 'titulo' = v_antes -> 'titulo'
       and v_nova -> 'explicacao' = v_antes -> 'explicacao' then
      return new;
    end if;
  end if;
  if tg_table_name = 'trabalhadores_rotinas' then
    v_tarefa := (v_nova ->> 'tarefa_de_origem_id')::uuid;
  elsif tg_table_name = 'trabalhadores_ensaio_casos' then
    -- A resposta de um caso já criado, de outra pessoa, ainda pode entrar.
    if tg_op = 'UPDATE' then return new; end if;
    select tarefa_id into v_tarefa from public.trabalhadores_ensaios
     where organization_id = new.organization_id and id = (v_nova ->> 'ensaio_id')::uuid;
  elsif tg_table_name = 'trabalhadores_itens' then
    select tarefa_id, execucao_id is not null and (v_nova -> 'antes' is distinct from v_antes -> 'antes'
                                                  or v_nova -> 'depois' is distinct from v_antes -> 'depois')
      into v_tarefa, v_confere from public.trabalhadores_propostas
     where organization_id = new.organization_id and id = (v_nova ->> 'proposta_id')::uuid;
  elsif tg_table_name in ('trabalhadores_relatorios', 'trabalhadores_achados', 'trabalhadores_provas') then
    -- O `tarefa_id` do achado é o de quem o corrige: a tarefa que o escreveu é a da execução do relatório.
    v_execucao := (v_nova ->> 'execucao_id')::uuid;
    if v_execucao is null then
      select r.execucao_id into v_execucao from public.trabalhadores_relatorios r
       where r.organization_id = new.organization_id and r.id = coalesce((v_nova ->> 'relatorio_id')::uuid, (
         select a.relatorio_id from public.trabalhadores_achados a
          where a.organization_id = new.organization_id and a.id = (v_nova ->> 'achado_id')::uuid));
    end if;
    select tarefa_id into v_tarefa from public.trabalhadores_execucoes where organization_id = new.organization_id and id = v_execucao;
  else
    v_tarefa := (v_nova ->> 'tarefa_id')::uuid;
  end if;
  if v_tarefa is null then return new; end if;
  -- Só a linha nova espera a redação. A que já existe está travada por quem a altera, e a redação passa por ela depois da
  -- tarefa: esperar pela tarefa aqui travaria as duas. Uma vê a outra pela própria linha.
  if tg_op = 'INSERT' then
    perform 1 from public.organizations where id = new.organization_id for key share;
    perform 1 from public.trabalhadores_tarefas where organization_id = new.organization_id and id = v_tarefa for key share;
  elsif tg_table_name = 'trabalhadores_rotinas' then
    perform 1 from public.trabalhadores_tarefas where organization_id = new.organization_id and id = v_tarefa for key share;
  end if;
  if exists (select 1 from public.trabalhadores_tarefas
              where organization_id = new.organization_id and id = v_tarefa and redigido_em is not null) then
    raise exception 'trabalhadores_tarefa_redigida';
  end if;
  -- A rotina repete o limite da tarefa de que nasceu; se ele já foi apagado, não há o que repetir.
  if tg_table_name = 'trabalhadores_rotinas' and tg_op = 'INSERT' and exists (
       select 1 from public.trabalhadores_tarefas where organization_id = new.organization_id and id = v_tarefa
          and ((limitada_a_canal and v_nova #>> '{parametros,canal_id}' is null)
            or (limitada_a_funil and v_nova #>> '{parametros,pipeline_id}' is null))) then
    raise exception 'trabalhadores_limite_apagado';
  end if;
  -- O que a execução escreve resume o que ela leu e o que chegou até ela (`recebem`).
  -- Tarefa já redigida não conta: o texto dela não existe mais.
  v_confere := v_confere or tg_table_name in ('trabalhadores_relatorios', 'trabalhadores_entregas')
    or (tg_op = 'INSERT' and tg_table_name in ('trabalhadores_achados', 'trabalhadores_provas'))
    or (tg_table_name in ('trabalhadores_propostas', 'trabalhadores_comentarios') and v_nova ->> 'execucao_id' is not null);
  if not v_confere then return new; end if;
  if public.fn_trabalhadores_alvo_recusado(new.organization_id, 'conversa', (v_nova ->> 'conversation_id')::uuid) is not null then
    raise exception 'trabalhadores_alvo_fora';
  end if;
  -- Calculada antes, uma vez: dentro da consulta, o Postgres a refaz a cada linha examinada.
  v_acima := public.fn_trabalhadores_raizes_acima(new.organization_id, v_tarefa);
  select array_agg(x.raiz_id), array_agg(x.em) into v_raizes, v_desde from (
    select t.raiz_id, min(least(l.lida_em, l.created_at)) as em from public.trabalhadores_tarefas t
      join public.trabalhadores_execucoes e on e.organization_id = t.organization_id and e.tarefa_id = t.id
      join public.trabalhadores_leituras l on l.organization_id = e.organization_id and l.execucao_id = e.id
      join public.conversations c on c.organization_id = l.organization_id and c.id = l.conversation_id
      left join public.contacts k on k.organization_id = c.organization_id and k.id = c.contact_id
     where t.organization_id = new.organization_id and t.redigido_em is null
       and t.raiz_id = any(v_acima)
       and (c.is_group or k.is_personal or k.is_anonymized)
     group by t.raiz_id) x;
  if cardinality(v_raizes) > 0 and exists (
       select 1 from public.fn_trabalhadores_recebem(new.organization_id, v_raizes, v_desde) x where x.id = v_tarefa) then
    raise exception 'trabalhadores_alvo_fora';
  end if;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_texto_redigido() from public, anon, authenticated, service_role;
