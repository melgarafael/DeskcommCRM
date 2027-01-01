-- manifest: **Trabalhadores: a tarefa volta sozinha quando o teste que o trabalhador pediu termina.** Hoje o teste roda depois da execução e ninguém lê o resultado. `fn_trabalhadores_teste_pedido` (nova) lê a marca `volta` que o aplicativo grava em `ensaio_iniciado`; com teste aberto, `fn_trabalhadores_pendencia` segura a tarefa em `acompanhando` (e a mãe com ela), por 24 horas no máximo; `fn_trabalhadores_entregou` aceita a execução que parou para esperar o teste, menos a que deixou análise pela metade; `fn_trabalhadores_pedido_novo`, `fn_trabalhadores_acordar` e `fn_trabalhadores_assentar` abrem uma execução por teste terminado. `fn_trabalhadores_rotina_proxima` deixa de tirar a espera pelo login quando alguém muda o horário ou o fuso da rotina, o que fechava e reabria o aviso. Sem tabela, coluna nem linha mudada; evento sem a marca vale como antes. Parte das versões da 9860. O baseline traz as mesmas funções no bloco do módulo.

-- O teste que o trabalhador pediu nesta tarefa e que o traz de volta. 'aberto': ainda compara. 'por_ler': terminou depois que a
-- última execução começou, e ninguém leu. Só conta o pedido que o aplicativo marcou com `volta`; o de uma pessoa não tem a marca.
-- Proposta já decidida não espera mais teste. A execução que deixou uma análise pela metade falha, com teste pedido ou não.
-- O aplicativo encerra em uma hora o teste parado. As 24 horas são para quando nem ele roda, ou o módulo está desligado: a
-- tarefa, e a mãe que espera por ela, não ficam presas.
create or replace function public.fn_trabalhadores_teste_pedido(p_org uuid, p_tarefa uuid)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $f$
declare
  v_comecou bigint;
begin
  select max(seq) into v_comecou from public.trabalhadores_eventos
   where organization_id = p_org and tarefa_id = p_tarefa and tipo in ('execucao_iniciada', 'execucao_retomada');
  return (
    with pedidos as (
      select n.situacao in ('na_fila', 'rodando') and v.created_at > now() - interval '24 hours' as aberto,
             greatest(v.seq, (select max(f.seq) from public.trabalhadores_eventos f
                               where f.organization_id = p_org and f.tarefa_id = p_tarefa and f.tipo = 'ensaio_concluido'
                                 and f.dados ->> 'ensaio_id' = v.dados ->> 'ensaio_id')) as ultimo
        from public.trabalhadores_eventos v
        join public.trabalhadores_ensaios n on n.organization_id = v.organization_id and n.id::text = v.dados ->> 'ensaio_id'
        left join public.trabalhadores_propostas p on p.organization_id = n.organization_id and p.id = n.proposta_id
       where v.organization_id = p_org and v.tarefa_id = p_tarefa and v.tipo = 'ensaio_iniciado' and v.dados ->> 'volta' = 'true'
         and (n.proposta_id is null or p.situacao = 'em_revisao')
         and not exists (select 1 from public.trabalhadores_relatorios r where r.organization_id = p_org and r.execucao_id = v.execucao_id
                            and not exists (select 1 from public.trabalhadores_entregas g
                                             where g.organization_id = p_org and g.execucao_id = r.execucao_id))
    )
    select case when bool_or(aberto) then 'aberto' when bool_or(ultimo > v_comecou) then 'por_ler' end from pedidos);
end;
$f$;
revoke execute on function public.fn_trabalhadores_teste_pedido(uuid, uuid) from public, anon, authenticated, service_role;

-- O que ainda precisa ser lido: a resposta ou o pedido de ajuste que uma pessoa fez depois que a última execução começou, ou o
-- teste que terminou desde então. Com pergunta em aberto ou parte delegada em andamento, o teste espera: a volta delas o lê.
create or replace function public.fn_trabalhadores_pedido_novo(p_org uuid, p_tarefa uuid)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return exists (select 1 from public.trabalhadores_comentarios
                  where organization_id = p_org and tarefa_id = p_tarefa and tipo in ('resposta', 'pedido_de_ajuste')
                    and created_at > (select max(iniciada_em) from public.trabalhadores_execucoes
                                       where organization_id = p_org and tarefa_id = p_tarefa))
      -- Sem teste, a resposta é não, nunca nulo: quem chama pergunta `not`.
      or (coalesce(public.fn_trabalhadores_teste_pedido(p_org, p_tarefa) = 'por_ler', false)
          and public.fn_trabalhadores_pendencia(p_org, p_tarefa) is distinct from 'aguardando_resposta'
          and not public.fn_trabalhadores_filhas_abertas(p_org, p_tarefa));
end;
$f$;
revoke execute on function public.fn_trabalhadores_pedido_novo(uuid, uuid) from public, anon, authenticated, service_role;

-- O que impede a tarefa de concluir, na ordem em que a pessoa precisa agir. Nulo: nada.
create or replace function public.fn_trabalhadores_pendencia(p_org uuid, p_tarefa uuid)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  if exists (
    select 1 from public.trabalhadores_comentarios p
     where p.organization_id = p_org and p.tarefa_id = p_tarefa and p.tipo = 'pergunta'
       and not exists (select 1 from public.trabalhadores_comentarios r
                        where r.organization_id = p_org and r.tarefa_id = p_tarefa and r.responde_a = p.id and r.tipo = 'resposta')
  ) then return 'aguardando_resposta'; end if;
  if exists (select 1 from public.trabalhadores_propostas where organization_id = p_org and tarefa_id = p_tarefa
              and situacao in ('em_revisao', 'aprovada', 'aplicando')) then return 'em_revisao'; end if;
  -- Ninguém sabe ainda se este efeito aconteceu.
  if exists (select 1 from public.trabalhadores_propostas p
               join public.trabalhadores_itens i on i.organization_id = p.organization_id and i.proposta_id = p.id
              where p.organization_id = p_org and p.tarefa_id = p_tarefa and i.situacao = 'incerto') then return 'em_revisao'; end if;
  if public.fn_trabalhadores_filhas_abertas(p_org, p_tarefa) then return 'bloqueada'; end if;
  if exists (select 1 from public.trabalhadores_avaliacoes where organization_id = p_org and tarefa_id = p_tarefa
              and situacao = 'agendada')
     or exists (select 1 from public.trabalhadores_propostas where organization_id = p_org and tarefa_id = p_tarefa
                 and medicao_pendente_desde is not null)
     or public.fn_trabalhadores_teste_pedido(p_org, p_tarefa) = 'aberto' then return 'acompanhando'; end if;
  return null;
end;
$f$;
revoke execute on function public.fn_trabalhadores_pendencia(uuid, uuid) from public, anon, authenticated, service_role;

-- `filhas_terminaram` só acorda a mãe que estava esperando por elas, e quando não resta nenhuma. `teste_terminou` só acorda quem
-- pediu o teste e ainda não o leu, e nunca o que a varredura cancelaria em seguida: a proposta aberta iria junto.
create or replace function public.fn_trabalhadores_acordar(p_org uuid, p_tarefa uuid, p_motivo text, p_autor uuid default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_situacao text;
  v_execucao uuid;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  perform public.fn_trabalhadores_travar(p_org, p_tarefa);
  select situacao into v_situacao from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa;
  if not found then raise exception 'trabalhadores_tarefa_inexistente'; end if;
  if v_situacao in ('concluida', 'falhou', 'cancelada', 'pausada') or public.fn_trabalhadores_dependencia(p_org, p_tarefa) is not null then
    return null;
  end if;
  if p_motivo = 'filhas_terminaram' and (v_situacao <> 'bloqueada' or public.fn_trabalhadores_filhas_abertas(p_org, p_tarefa)) then
    return null;
  end if;
  if p_motivo = 'teste_terminou' and (not public.fn_trabalhadores_pedido_novo(p_org, p_tarefa)
       or public.fn_trabalhadores_limite_apagado(p_org, p_tarefa)
       or exists (select 1 from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa and redigido_em is not null)
       or public.fn_trabalhadores_papel(p_org, (select id from public.trabalhadores_execucoes where organization_id = p_org
            and tarefa_id = p_tarefa order by tentativa desc limit 1)) is null) then
    return null;
  end if;
  v_execucao := public.fn_trabalhadores_enfileirar(p_org, p_tarefa, p_autor);
  if v_execucao is not null and v_situacao <> 'na_fila' then
    perform public.fn_trabalhadores_evento(p_org, p_tarefa, v_execucao, 'tarefa_liberada', 'servidor', null, jsonb_build_object('motivo', p_motivo));
  end if;
  return v_execucao;
end;
$f$;
revoke execute on function public.fn_trabalhadores_acordar(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_acordar(uuid, uuid, text, uuid) to service_role;

-- Sem execução aberta: conclui, ou fica na situação do que ainda falta.
create or replace function public.fn_trabalhadores_assentar(p_org uuid, p_tarefa uuid, p_autor uuid default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_situacao text;
  v_redigido_em timestamptz;
  v_pendencia text;
  v_motivo text;
begin
  select situacao, redigido_em into v_situacao, v_redigido_em from public.trabalhadores_tarefas
   where organization_id = p_org and id = p_tarefa for update;
  if v_situacao is null or v_situacao in ('concluida', 'falhou', 'cancelada', 'pausada')
     or exists (select 1 from public.trabalhadores_execucoes where organization_id = p_org and tarefa_id = p_tarefa
                 and situacao in ('na_fila', 'rodando', 'parando')) then
    return;
  end if;
  v_pendencia := public.fn_trabalhadores_pendencia(p_org, p_tarefa);
  if v_pendencia is null and v_redigido_em is null then
    -- As filhas, ou o teste, terminaram enquanto ela esperava outra coisa: falta ler o que trouxeram.
    v_motivo := case when exists (
       select 1 from public.trabalhadores_tarefas where organization_id = p_org and tarefa_mae_id = p_tarefa
          and encerrada_em > (select max(terminada_em) from public.trabalhadores_execucoes
                               where organization_id = p_org and tarefa_id = p_tarefa and iniciada_em is not null)) then 'filhas_terminaram'
      when public.fn_trabalhadores_teste_pedido(p_org, p_tarefa) = 'por_ler' then 'teste_terminou' end;
  end if;
  if v_motivo is not null then
    perform public.fn_trabalhadores_evento(p_org, p_tarefa, public.fn_trabalhadores_enfileirar(p_org, p_tarefa, p_autor),
      'tarefa_liberada', 'servidor', null, jsonb_build_object('motivo', v_motivo));
  elsif v_pendencia is null then
    perform public.fn_trabalhadores_encerrar_tarefa(p_org, p_tarefa, 'concluida', null, p_autor);
  elsif v_pendencia <> v_situacao then
    update public.trabalhadores_tarefas set situacao = v_pendencia, motivo = null where organization_id = p_org and id = p_tarefa;
  end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_assentar(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- Quem diz que terminou bem é o que ficou gravado, não o executor. O relatório sozinho não conta: a entrega vem por último, e
-- sem ela a gravação da análise parou no meio.
create or replace function public.fn_trabalhadores_entregou(p_org uuid, p_execucao uuid)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return exists (select 1 from public.trabalhadores_entregas where organization_id = p_org and execucao_id = p_execucao)
      or exists (select 1 from public.trabalhadores_propostas where organization_id = p_org and execucao_id = p_execucao)
      or exists (select 1 from public.trabalhadores_comentarios
                  where organization_id = p_org and execucao_id = p_execucao and tipo = 'pergunta')
      or exists (select 1 from public.trabalhadores_tarefas
                  where organization_id = p_org and origem = 'trabalhador' and origem_id = p_execucao and tarefa_mae_id is not null)
      -- Pediu um teste e parou: ela volta com o resultado. Com a análise pela metade, não.
      or exists (select 1 from public.trabalhadores_execucoes e
                   join public.trabalhadores_eventos v on v.organization_id = e.organization_id and v.tarefa_id = e.tarefa_id and v.execucao_id = e.id
                  where e.organization_id = p_org and e.id = p_execucao and v.tipo = 'ensaio_iniciado' and v.dados ->> 'volta' = 'true'
                    and not exists (select 1 from public.trabalhadores_relatorios where organization_id = p_org and execucao_id = p_execucao));
end;
$f$;
revoke execute on function public.fn_trabalhadores_entregou(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.fn_trabalhadores_rotina_proxima()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  -- Ligada e à espera da conta, ela segue esperando: mudar o horário ou o fuso não conecta a conta. Quem tira é `agendar`.
  if new.situacao = 'ativa' and new.motivo_pausa is distinct from 'login_vencido' then new.motivo_pausa := null; end if;
  if tg_op = 'UPDATE' then
    if old.situacao = 'pausada' and new.situacao = 'ativa' then
      new.falhas_seguidas := 0;
      new.motivo_pausa := null;
    end if;
  end if;
  new.proxima_em := case when new.situacao = 'ativa' and new.gatilho = 'horario'
    then public.fn_trabalhadores_proxima_em(new.periodicidade, new.dia_semana, new.hora, new.fuso, now()) end;
  return new;
end;
$f$;
revoke execute on function public.fn_trabalhadores_rotina_proxima() from public, anon, authenticated, service_role;
