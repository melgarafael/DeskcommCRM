-- manifest: **Trabalhadores: a tarefa volta sozinha quando o teste que o trabalhador pediu termina.** Hoje o teste roda depois da execução e ninguém lê o resultado. `fn_trabalhadores_teste_pedido` (nova) lê a marca `volta` que o aplicativo grava em `ensaio_iniciado`; com teste aberto, `fn_trabalhadores_pendencia` segura a tarefa em `acompanhando` (e a mãe com ela), por 24 horas no máximo; `fn_trabalhadores_entregou` aceita a execução que parou para esperar o teste, menos a que deixou análise pela metade; `fn_trabalhadores_pedido_novo`, `fn_trabalhadores_acordar` e `fn_trabalhadores_assentar` abrem uma execução por teste terminado, e `fn_trabalhadores_so_o_teste` (nova) reconhece essa execução: `fn_trabalhadores_decidir` a tira da fila quando a pessoa decide, `fn_trabalhadores_fechar` a encerra sem cancelar a tarefa, a proposta nem a medição, e `fn_trabalhadores_varrer` recolhe a tarefa em revisão com teste por ler. `fn_trabalhadores_mudar` marca do mesmo jeito a volta que a pessoa abre ao retomar uma tarefa pausada. `fn_trabalhadores_rotina_proxima` deixa de tirar a espera pelo login quando alguém muda o horário ou o fuso da rotina, o que fechava e reabria o aviso. Sem tabela, coluna nem linha mudada; evento sem a marca vale como antes. Parte das versões da 9860. O baseline traz as mesmas funções no bloco do módulo.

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
                                 and f.dados ->> 'ensaio_id' = v.dados ->> 'ensaio_id'
                                 -- Depois do prazo ela já voltou sem ele: o teste que fecha mais tarde não a traz outra vez.
                                 and f.created_at <= v.created_at + interval '24 hours')) as ultimo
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

-- Esta execução só existe porque um teste terminou: ninguém pediu mais nada desde que ela abriu. Quem a abre diz isso em
-- `tarefa_liberada`.
create or replace function public.fn_trabalhadores_so_o_teste(p_org uuid, p_execucao uuid)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  return exists (
    select 1 from public.trabalhadores_execucoes e
      join public.trabalhadores_eventos v on v.organization_id = e.organization_id and v.tarefa_id = e.tarefa_id and v.execucao_id = e.id
     where e.organization_id = p_org and e.id = p_execucao and v.tipo = 'tarefa_liberada' and v.dados ->> 'motivo' = 'teste_terminou'
       and not exists (select 1 from public.trabalhadores_comentarios c
                        where c.organization_id = p_org and c.tarefa_id = e.tarefa_id and c.tipo in ('resposta', 'pedido_de_ajuste')
                          and c.created_at > v.created_at));
end;
$f$;
revoke execute on function public.fn_trabalhadores_so_o_teste(uuid, uuid) from public, anon, authenticated, service_role;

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
  v_aberta record;
begin
  select situacao, redigido_em into v_situacao, v_redigido_em from public.trabalhadores_tarefas
   where organization_id = p_org and id = p_tarefa for update;
  if v_situacao is null or v_situacao in ('concluida', 'falhou', 'cancelada', 'pausada') then return; end if;
  select id, situacao into v_aberta from public.trabalhadores_execucoes
   where organization_id = p_org and tarefa_id = p_tarefa and situacao in ('na_fila', 'rodando', 'parando');
  if found then
    -- Ia só ler um teste que já não interessa, como o de uma proposta decidida: sai da fila, e `fechar` assenta a tarefa.
    if v_aberta.situacao = 'na_fila' and public.fn_trabalhadores_so_o_teste(p_org, v_aberta.id)
       and public.fn_trabalhadores_teste_pedido(p_org, p_tarefa) is distinct from 'por_ler' then
      perform public.fn_trabalhadores_fechar(p_org, v_aberta.id, 'cancelada', null);
    end if;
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
    -- Só esperava o teste de uma proposta que já não espera decisão: quem abre a tarefa precisa saber por que não há conclusão.
    if v_redigido_em is null and not exists (select 1 from public.trabalhadores_entregas where organization_id = p_org and tarefa_id = p_tarefa)
       and exists (select 1 from public.trabalhadores_eventos where organization_id = p_org and tarefa_id = p_tarefa
                      and tipo = 'ensaio_iniciado' and dados ->> 'volta' = 'true') then
      begin
        insert into public.trabalhadores_entregas (organization_id, tarefa_id, tipo, titulo, resumo)
          select p_org, p_tarefa, 'texto', x.titulo, x.resumo from public.organizations o join (values
            (false, 'O trabalhador não chegou a ler o teste',
              'A proposta deixou de esperar uma decisão antes disso. Por isso, não há conclusão dele sobre o teste. O resultado fica na tela da proposta.'),
            (true, 'El trabajador no llegó a leer la prueba',
              'La propuesta dejó de esperar una decisión antes de eso. Por eso, no hay una conclusión suya sobre la prueba. El resultado queda en la pantalla de la propuesta.')
          ) as x(es, titulo, resumo) on x.es = coalesce(o.locale ilike 'es%', false) where o.id = p_org;
      -- O gatilho pode recusar texto em tarefa de quem foi apagado: o aviso se perde, a decisão da pessoa não.
      exception when raise_exception then
        raise warning 'fn_trabalhadores_assentar: sqlstate %', sqlstate;
      end;
    end if;
    perform public.fn_trabalhadores_encerrar_tarefa(p_org, p_tarefa, 'concluida', null, p_autor);
  elsif v_pendencia <> v_situacao then
    update public.trabalhadores_tarefas set situacao = v_pendencia, motivo = null where organization_id = p_org and id = p_tarefa;
  end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_assentar(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- O único lugar que grava estado final de execução.
create or replace function public.fn_trabalhadores_fechar(p_org uuid, p_execucao uuid, p_situacao text, p_motivo text)
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_tarefa record;
  v_execucao record;
  v_pendencia text;
  v_so_o_teste boolean;
  v_nova uuid;
  c_teste constant jsonb := '{"motivo": "teste_terminou"}';
begin
  select t.id, t.situacao into v_tarefa
    from public.trabalhadores_tarefas t join public.trabalhadores_execucoes e
      on e.organization_id = t.organization_id and e.tarefa_id = t.id
   where e.organization_id = p_org and e.id = p_execucao;
  if not found then return; end if;
  perform public.fn_trabalhadores_travar(p_org, v_tarefa.id);
  select id, situacao into v_tarefa from public.trabalhadores_tarefas where organization_id = p_org and id = v_tarefa.id;
  update public.trabalhadores_execucoes set situacao = p_situacao, motivo_falha = p_motivo, terminada_em = clock_timestamp(),
         reservado_microdolares = 0
   where organization_id = p_org and id = p_execucao and situacao in ('na_fila', 'rodando', 'parando')
   returning tentativa, continua_de, api_token_id, custo_microdolares, conta_id, iniciada_em into v_execucao;
  if not found then return; end if;
  -- O fornecedor recusou este login: sem a marca da entrada, a ligação espera a pessoa conectar de novo, mesmo que o servidor
  -- reinicie e volte a se dizer conectado. Quem já conectou de novo enquanto ela rodava fica como está.
  if p_motivo = 'login_vencido' then
    update public.trabalhadores_contas set situacao = 'vencida', sessao = null, situacao_em = clock_timestamp()
     where organization_id = p_org and id = v_execucao.conta_id and modalidade = 'conta' and situacao <> 'desconectada'
       and conectada_em <= v_execucao.iniciada_em;
  end if;
  update public.api_tokens set revoked_at = now()
   where id = v_execucao.api_token_id and organization_id = p_org and revoked_at is null;
  update public.trabalhadores_tarefas set gasto_microdolares = gasto_microdolares + coalesce(v_execucao.custo_microdolares, 0)
   where organization_id = p_org and id = v_tarefa.id;
  perform public.fn_trabalhadores_evento(p_org, v_tarefa.id, p_execucao, 'execucao_encerrada', 'servidor', null,
    jsonb_build_object('situacao', p_situacao, 'motivo', p_motivo, 'tentativa', v_execucao.tentativa));
  if v_tarefa.situacao in ('concluida', 'falhou', 'cancelada', 'pausada') then return; end if;

  v_so_o_teste := public.fn_trabalhadores_so_o_teste(p_org, p_execucao);
  -- Voltou só para ler um teste, e quem a encerra é o servidor, ou a decisão da pessoa (sem motivo): sai só esta execução. A
  -- proposta, a medição e as partes em andamento ficam. Sem nada disso para guardar, a tarefa é cancelada como as outras.
  if p_situacao = 'cancelada' and v_so_o_teste and (p_motivo is null or public.fn_trabalhadores_pendencia(p_org, v_tarefa.id) is not null) then
    perform public.fn_trabalhadores_assentar(p_org, v_tarefa.id);
    return;
  end if;
  if p_situacao = 'cancelada' then
    perform public.fn_trabalhadores_cancelar(p_org, public.fn_trabalhadores_arvore(p_org, v_tarefa.id), v_tarefa.id, p_motivo, null);
    return;
  end if;
  -- Uma repetição só: quem já nasceu de uma falha passageira não ganha outra.
  if p_situacao = 'falhou' and p_motivo in ('fornecedor_fora', 'executor_caiu')
     and not exists (select 1 from public.trabalhadores_execucoes
                      where organization_id = p_org and id = v_execucao.continua_de and situacao = 'falhou'
                        and motivo_falha in ('fornecedor_fora', 'executor_caiu')) then
    v_nova := public.fn_trabalhadores_enfileirar(p_org, v_tarefa.id, null);
    if v_so_o_teste then perform public.fn_trabalhadores_evento(p_org, v_tarefa.id, v_nova, 'tarefa_liberada', 'servidor', null, c_teste); end if;
    return;
  end if;
  -- A conta chegou ao limite e o fornecedor disse quando volta: a próxima tentativa espera na fila, e `reivindicar` segura a
  -- conta até lá. Três esperas desde que uma pessoa mandou tentar; a quarta recusa encerra. Seis dias, porque a fila desiste em sete.
  if p_situacao = 'falhou' and p_motivo = 'limite_do_plano'
     and exists (select 1 from public.trabalhadores_contas
                  where organization_id = p_org and id = v_execucao.conta_id and modalidade = 'conta'
                    and limite_ate > now() and limite_ate <= now() + interval '6 days')
     and (select count(*) from public.trabalhadores_execucoes
           where organization_id = p_org and tarefa_id = v_tarefa.id and motivo_falha = 'limite_do_plano'
             and terminada_em > coalesce((select max(created_at) from public.trabalhadores_eventos
                                           where organization_id = p_org and tarefa_id = v_tarefa.id and tipo = 'tarefa_retomada'), '-infinity')) <= 3 then
    v_nova := public.fn_trabalhadores_enfileirar(p_org, v_tarefa.id, null);
    if v_so_o_teste then perform public.fn_trabalhadores_evento(p_org, v_tarefa.id, v_nova, 'tarefa_liberada', 'servidor', null, c_teste); end if;
    return;
  end if;
  -- Terminando bem ou mal, o que a pessoa pediu enquanto ela rodava abre outra tentativa.
  if public.fn_trabalhadores_pedido_novo(p_org, v_tarefa.id) then
    v_so_o_teste := not exists (select 1 from public.trabalhadores_comentarios
                                 where organization_id = p_org and tarefa_id = v_tarefa.id and tipo in ('resposta', 'pedido_de_ajuste')
                                   and created_at > v_execucao.iniciada_em);
    v_nova := public.fn_trabalhadores_enfileirar(p_org, v_tarefa.id, null);
    if v_so_o_teste then perform public.fn_trabalhadores_evento(p_org, v_tarefa.id, v_nova, 'tarefa_liberada', 'servidor', null, c_teste); end if;
    return;
  end if;
  if p_situacao = 'concluida' then
    perform public.fn_trabalhadores_assentar(p_org, v_tarefa.id);
    return;
  end if;
  -- Falhou, mas o que ela já entregou ainda espera alguém: a tarefa não some da vista.
  v_pendencia := public.fn_trabalhadores_pendencia(p_org, v_tarefa.id);
  if v_pendencia is null then
    perform public.fn_trabalhadores_encerrar_tarefa(p_org, v_tarefa.id, 'falhou', p_motivo);
  else
    update public.trabalhadores_tarefas set situacao = v_pendencia, motivo = p_motivo
     where organization_id = p_org and id = v_tarefa.id;
  end if;
end;
$f$;
revoke execute on function public.fn_trabalhadores_fechar(uuid, uuid, text, text) from public, anon, authenticated, service_role;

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

create or replace function public.fn_trabalhadores_mudar(p_org uuid, p_tarefa uuid, p_acao text, p_autor uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_tarefa record;
  v_execucao record;
  v_trabalhador uuid;
  v_dependencia text;
  v_pendencia text;
  v_nova uuid;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  if not public.fn_trabalhadores_autor_vale(p_org, p_autor) then raise exception 'trabalhadores_autor_sem_acesso'; end if;
  perform public.fn_trabalhadores_travar(p_org, p_tarefa);
  select situacao, motivo, trabalhador_id, tipo into v_tarefa from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa;
  if not found then raise exception 'trabalhadores_tarefa_inexistente'; end if;
  if v_tarefa.situacao in ('concluida', 'cancelada') or (v_tarefa.situacao = 'falhou' and p_acao = 'cancelar') then
    raise exception 'trabalhadores_tarefa_encerrada';
  end if;
  select id, situacao into v_execucao from public.trabalhadores_execucoes
   where organization_id = p_org and tarefa_id = p_tarefa and situacao in ('na_fila', 'rodando', 'parando');

  if p_acao = 'pausar' then
    if v_tarefa.situacao in ('falhou', 'pausada') then raise exception 'trabalhadores_acao_indisponivel'; end if;
    -- Pausada, ela já não espera a vez: o motivo da espera sai.
    update public.trabalhadores_tarefas set situacao = 'pausada', motivo = case situacao when 'na_fila' then null else motivo end
     where organization_id = p_org and id = p_tarefa;
    if v_execucao.situacao = 'na_fila' then
      perform public.fn_trabalhadores_fechar(p_org, v_execucao.id, 'cancelada', 'cancelada_pela_pessoa');
    elsif v_execucao.situacao = 'rodando' then
      update public.trabalhadores_execucoes set situacao = 'parando', motivo_falha = 'cancelada_pela_pessoa'
       where organization_id = p_org and id = v_execucao.id;
    end if;
    perform public.fn_trabalhadores_evento(p_org, p_tarefa, null, 'tarefa_pausada', 'pessoa', p_autor);

  elsif p_acao = 'retomar' then
    if v_tarefa.situacao not in ('pausada', 'falhou')
       and not (v_tarefa.situacao = 'bloqueada' and v_tarefa.motivo is not distinct from 'dependencia_falhou') then
      raise exception 'trabalhadores_acao_indisponivel';
    end if;
    if v_execucao.situacao = 'parando' then raise exception 'trabalhadores_ainda_parando'; end if;
    if public.fn_trabalhadores_limite_apagado(p_org, p_tarefa) then raise exception 'trabalhadores_limite_apagado'; end if;
    if v_tarefa.tipo <> 'contribuir' then
      perform public.fn_trabalhadores_conferir_titular(p_org, v_tarefa.trabalhador_id, p_autor);
      perform public.fn_trabalhadores_conferir_responsaveis(p_org, p_tarefa);
    end if;
    if v_tarefa.situacao = 'bloqueada' then
      -- Quem retoma uma tarefa bloqueada por falha de outra decidiu seguir sem ela, daqui em diante.
      update public.trabalhadores_dependencias d set dispensada_em = now() from public.trabalhadores_tarefas o
       where d.organization_id = p_org and d.tarefa_id = p_tarefa and d.dispensada_em is null
         and o.organization_id = d.organization_id and o.id = d.depende_de_id and o.situacao in ('falhou', 'cancelada');
    end if;
    v_dependencia := public.fn_trabalhadores_dependencia(p_org, p_tarefa);
    v_pendencia := public.fn_trabalhadores_pendencia(p_org, p_tarefa);
    if v_tarefa.situacao <> 'falhou' and v_dependencia is not null then
      update public.trabalhadores_tarefas
         set situacao = 'bloqueada', motivo = case v_dependencia when 'dependencia_falhou' then v_dependencia end
       where organization_id = p_org and id = p_tarefa;
    elsif v_tarefa.situacao = 'pausada' and not public.fn_trabalhadores_filhas_abertas(p_org, p_tarefa)
          and public.fn_trabalhadores_pedido_novo(p_org, p_tarefa) then
      v_nova := public.fn_trabalhadores_enfileirar(p_org, p_tarefa, p_autor);
      -- Sem recado da pessoa por ler, ela volta só pelo teste que terminou durante a pausa.
      if not exists (select 1 from public.trabalhadores_comentarios
                      where organization_id = p_org and tarefa_id = p_tarefa and tipo in ('resposta', 'pedido_de_ajuste')
                        and created_at > (select max(iniciada_em) from public.trabalhadores_execucoes
                                           where organization_id = p_org and tarefa_id = p_tarefa)) then
        perform public.fn_trabalhadores_evento(p_org, p_tarefa, v_nova, 'tarefa_liberada', 'servidor', null, '{"motivo": "teste_terminou"}');
      end if;
    elsif v_tarefa.situacao = 'pausada' and (v_pendencia is not null or (
            select situacao from public.trabalhadores_execucoes where organization_id = p_org and tarefa_id = p_tarefa and iniciada_em is not null
             order by tentativa desc limit 1) = 'concluida') then
      -- O trabalho ficou pronto enquanto ela estava pausada: não há o que refazer.
      update public.trabalhadores_tarefas set situacao = coalesce(v_pendencia, 'em_execucao'), motivo = null
       where organization_id = p_org and id = p_tarefa;
      perform public.fn_trabalhadores_assentar(p_org, p_tarefa, p_autor);
    else
      perform public.fn_trabalhadores_enfileirar(p_org, p_tarefa, p_autor);
    end if;
    perform public.fn_trabalhadores_evento(p_org, p_tarefa, null, 'tarefa_retomada', 'pessoa', p_autor);

  elsif p_acao = 'cancelar' then
    perform public.fn_trabalhadores_cancelar(p_org, public.fn_trabalhadores_arvore(p_org, p_tarefa), p_tarefa, 'cancelada_pela_pessoa', p_autor);

  elsif p_acao ~ '^atribuir:[0-9a-fA-F-]{36}$' then
    v_trabalhador := substr(p_acao, 10)::uuid;
    if v_execucao.situacao in ('rodando', 'parando') then raise exception 'trabalhadores_em_execucao'; end if;
    if not exists (select 1 from public.trabalhadores_equipe
                    where organization_id = p_org and id = v_trabalhador and situacao = 'ativo' and arquivado_em is null) then
      raise exception 'trabalhadores_trabalhador_indisponivel';
    end if;
    if v_tarefa.tipo <> 'contribuir' then perform public.fn_trabalhadores_conferir_titular(p_org, v_trabalhador, p_autor); end if;
    -- Quem escolheu o trabalhador responde pela vez que ainda não começou.
    update public.trabalhadores_execucoes set autor = p_autor where organization_id = p_org and id = v_execucao.id;
    update public.trabalhadores_tarefas set trabalhador_id = v_trabalhador, motivo = case situacao when 'na_fila' then null else motivo end
     where organization_id = p_org and id = p_tarefa;
    perform public.fn_trabalhadores_evento(p_org, p_tarefa, null, 'tarefa_atribuida', 'pessoa', p_autor,
      jsonb_build_object('trabalhador_id', v_trabalhador));
  else
    raise exception 'trabalhadores_acao_invalida';
  end if;
  return (select situacao from public.trabalhadores_tarefas where organization_id = p_org and id = p_tarefa);
end;
$f$;
revoke execute on function public.fn_trabalhadores_mudar(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_mudar(uuid, uuid, text, uuid) to service_role;

-- O que ninguém veio encerrar. Um registro com problema não impede os outros.
create or replace function public.fn_trabalhadores_varrer()
returns integer language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_mudou integer := 0;
begin
  if to_regclass('public.trabalhadores_execucoes') is null then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  for v in
    select e.organization_id, e.id, e.situacao, e.motivo_falha, e.prazo_em, e.ultimo_sinal_em, 'execucao' as o_que
      from public.trabalhadores_execucoes e
     where (e.situacao in ('rodando', 'parando') and now() > e.prazo_em + interval '2 minutes')
        or (e.situacao = 'na_fila' and (public.fn_trabalhadores_papel(e.organization_id, e.id) is null
             or e.created_at < now() - interval '7 days'
             or (public.fn_trabalhadores_limite_apagado(e.organization_id, e.tarefa_id) and public.fn_trabalhadores_so_o_teste(e.organization_id, e.id))))
    union all
    select i.organization_id, i.id, i.situacao, null, null, null, 'item' from public.trabalhadores_itens i
     where i.situacao in ('aplicando', 'revertendo') and i.aplicando_desde < now() - interval '5 minutes'
    union all
    select p.organization_id, p.id, p.situacao, null, null, null, 'proposta' from public.trabalhadores_propostas p
     where p.situacao in ('em_revisao', 'aprovada', 'aplicando') and p.valida_ate < now()
    union all
    -- O aplicativo caiu entre aplicar e agendar as medições.
    select p.organization_id, p.id, p.situacao, null, null, null, 'medicao' from public.trabalhadores_propostas p
     where p.medicao_pendente_desde < now() - interval '10 minutes'
    union all
    select t.organization_id, t.id, t.situacao, null, null, null, 'tarefa' from public.trabalhadores_tarefas t
     where t.situacao in ('em_revisao', 'acompanhando')
       and public.fn_trabalhadores_pendencia(t.organization_id, t.id) is distinct from t.situacao
    union all
    -- Perdeu o canal ou o funil que a limitava. A que só espera decisão ou medição não olha mais nada: fica.
    select t.organization_id, t.id, t.situacao, null, null, null, 'limite' from public.trabalhadores_tarefas t
     where t.situacao not in ('concluida', 'falhou', 'cancelada', 'em_revisao', 'acompanhando')
       and public.fn_trabalhadores_limite_apagado(t.organization_id, t.id)
       -- A que voltou só para ler um teste sai sozinha, acima ou no próximo sinal: a proposta dela fica.
       and not exists (select 1 from public.trabalhadores_execucoes e
                        where e.organization_id = t.organization_id and e.tarefa_id = t.id and e.situacao in ('na_fila', 'rodando', 'parando')
                          and public.fn_trabalhadores_so_o_teste(e.organization_id, e.id))
    union all
    -- Em revisão com um teste por ler: o aviso do teste não chegou, ou ela esperava as partes que delegou.
    select t.organization_id, t.id, t.situacao, null, null, null, 'teste' from public.trabalhadores_tarefas t
     where t.situacao = 'em_revisao' and public.fn_trabalhadores_teste_pedido(t.organization_id, t.id) = 'por_ler'
    union all
    -- Bloqueada sem nada que a segure: o aviso de quem a segurava não chegou.
    select t.organization_id, t.id, t.situacao, null, null, null, 'bloqueada' from public.trabalhadores_tarefas t
     where t.situacao = 'bloqueada' and public.fn_trabalhadores_dependencia(t.organization_id, t.id) is null
       and not public.fn_trabalhadores_filhas_abertas(t.organization_id, t.id)
  loop
    begin
      -- Empresa sendo excluída agora leva a linha junto.
      perform 1 from public.organizations where id = v.organization_id for key share skip locked;
      continue when not found;
      if v.o_que = 'execucao' then
        if v.situacao = 'na_fila' then
          perform public.fn_trabalhadores_fechar(v.organization_id, v.id, 'cancelada',
            case when public.fn_trabalhadores_papel(v.organization_id, v.id) is null then 'autor_sem_acesso'
                 when public.fn_trabalhadores_limite_apagado(v.organization_id, (select tarefa_id from public.trabalhadores_execucoes
                        where organization_id = v.organization_id and id = v.id)) then 'limite_apagado' else 'esperou_demais' end);
        elsif public.fn_trabalhadores_entregou(v.organization_id, v.id) then
          perform public.fn_trabalhadores_fechar(v.organization_id, v.id, 'concluida', null);
        elsif v.situacao = 'parando' then
          perform public.fn_trabalhadores_fechar(v.organization_id, v.id,
            case when v.motivo_falha in ('limite_de_verba', 'limite_do_mes') then 'falhou' else 'cancelada' end, v.motivo_falha);
        else
          perform public.fn_trabalhadores_fechar(v.organization_id, v.id, 'falhou',
            case when v.ultimo_sinal_em < v.prazo_em - interval '2 minutes' then 'executor_caiu' else 'prazo_esgotado' end);
        end if;
      elsif v.o_que = 'item' then
        -- Pode ter acontecido: só quem procurar o efeito pela chave decide. Nunca volta a pendente.
        perform public.fn_trabalhadores_fechar_item(v.organization_id, v.id, 'incerto', 'sem_confirmacao', null);
      elsif v.o_que = 'proposta' then
        update public.trabalhadores_itens set situacao = 'pulado', motivo = 'proposta_vencida'
         where organization_id = v.organization_id and proposta_id = v.id and situacao = 'pendente' and v.situacao <> 'em_revisao';
        update public.trabalhadores_propostas set situacao = 'vencida'
         where organization_id = v.organization_id and id = v.id and situacao = 'em_revisao';
        perform public.fn_trabalhadores_fechar_proposta(v.organization_id, v.id, 'vencida');
        perform public.fn_trabalhadores_assentar(p.organization_id, p.tarefa_id) from public.trabalhadores_propostas p
          where p.organization_id = v.organization_id and p.id = v.id;
      elsif v.o_que = 'medicao' then
        perform public.fn_trabalhadores_medicoes_agendadas(v.organization_id, v.id);
      elsif v.o_que = 'limite' then
        perform public.fn_trabalhadores_cancelar(v.organization_id, array[v.id], v.id, 'limite_apagado', null);
      elsif v.o_que = 'teste' then
        continue when public.fn_trabalhadores_acordar(v.organization_id, v.id, 'teste_terminou') is null;
      elsif v.o_que = 'bloqueada' then
        perform public.fn_trabalhadores_acordar(v.organization_id, v.id, 'filhas_terminaram');
      else
        perform public.fn_trabalhadores_assentar(v.organization_id, v.id);
      end if;
      v_mudou := v_mudou + 1;
    exception when others then
      raise warning 'trabalhadores_varrer: % sqlstate %', v.o_que, sqlstate;
    end;
  end loop;
  return v_mudou;
end;
$f$;
revoke execute on function public.fn_trabalhadores_varrer() from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_varrer() to service_role;

-- ── Propostas
create or replace function public.fn_trabalhadores_decidir(
  p_org uuid, p_proposta uuid, p_impressao text, p_decisao text, p_autor uuid, p_excluidos uuid[] default '{}'::uuid[],
  p_comentario text default null, p_por_mandato boolean default false)
returns text language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v record;
  v_tarefa record;
  v_excluidos uuid[] := coalesce(p_excluidos, '{}'::uuid[]);
  v_itens integer;
  v_situacao text;
begin
  perform pg_advisory_xact_lock(hashtext('trabalhadores_fila'));
  if not public.fn_trabalhadores_empresa_ligada(p_org) then raise exception 'trabalhadores_empresa_desligada'; end if;
  if not public.fn_trabalhadores_autor_vale(p_org, p_autor) then raise exception 'trabalhadores_autor_sem_acesso'; end if;
  select tarefa_id into v from public.trabalhadores_propostas where organization_id = p_org and id = p_proposta;
  if not found then raise exception 'trabalhadores_proposta_inexistente'; end if;
  perform public.fn_trabalhadores_travar(p_org, v.tarefa_id);
  select t.id, t.situacao, t.raiz_id, t.criada_por, t.mandato, least(q.autonomia, coalesce(t.autonomia, 4)) as autonomia into v_tarefa
    from public.trabalhadores_tarefas t
    left join public.trabalhadores_equipe q on q.organization_id = t.organization_id and q.id = t.trabalhador_id
   where t.organization_id = p_org and t.id = v.tarefa_id;
  select * into v from public.trabalhadores_propostas where organization_id = p_org and id = p_proposta for update;
  if v.impressao is distinct from p_impressao then raise exception 'trabalhadores_proposta_mudou'; end if;
  if v.situacao <> 'em_revisao' or v.redigido_em is not null then raise exception 'trabalhadores_proposta_ja_decidida'; end if;
  if v.valida_ate <= now() then raise exception 'trabalhadores_proposta_vencida'; end if;
  if v_tarefa.situacao = 'cancelada' then raise exception 'trabalhadores_tarefa_encerrada'; end if;
  if (select count(*) from public.trabalhadores_itens where organization_id = p_org and proposta_id = p_proposta and id = any(v_excluidos))
     <> (select count(distinct x) from unnest(v_excluidos) x) then
    raise exception 'trabalhadores_item_inexistente';
  end if;
  perform 1 from public.trabalhadores_itens where organization_id = p_org and proposta_id = p_proposta order by id for update;

  if p_decisao = 'aprovar' then
    select count(*) into v_itens from public.trabalhadores_itens
     where organization_id = p_org and proposta_id = p_proposta and situacao = 'pendente' and id <> all(v_excluidos);
    if v_itens = 0 then raise exception 'trabalhadores_nada_a_aplicar'; end if;
    if jsonb_path_exists(v.efeitos, '$.** ? (@ == "desconhecido")') or exists (
         select 1 from public.trabalhadores_itens where organization_id = p_org and proposta_id = p_proposta and id <> all(v_excluidos)
            and jsonb_path_exists(efeitos, '$.** ? (@ == "desconhecido")')) then
      raise exception 'trabalhadores_efeito_desconhecido';
    end if;
    if p_por_mandato and not coalesce(
         v_tarefa.autonomia = 4 and v_tarefa.criada_por = p_autor
         and (v_tarefa.mandato -> 'operacoes') ? v.operacao
         and (v_tarefa.mandato ->> 'valido_ate')::timestamptz > now()
         -- O limite é da árvore inteira: dividir em filhas não o multiplica.
         and v_itens + (select count(*) from public.trabalhadores_tarefas t
                          join public.trabalhadores_propostas p on p.organization_id = t.organization_id and p.tarefa_id = t.id
                          join public.trabalhadores_itens i on i.organization_id = p.organization_id and i.proposta_id = p.id
                         where t.organization_id = p_org and t.raiz_id = v_tarefa.raiz_id and i.situacao <> 'excluido'
                           and exists (select 1 from public.trabalhadores_decisoes d where d.organization_id = p_org
                                          and d.proposta_id = p.id and d.por_mandato and d.decisao = 'aprovar'))
             <= (v_tarefa.mandato ->> 'max_itens')::integer
         and (v_tarefa.mandato ->> 'pipeline_id' is null or not exists (
               select 1 from public.trabalhadores_itens i
                where i.organization_id = p_org and i.proposta_id = p_proposta and i.id <> all(v_excluidos)
                  and not exists (select 1 from public.crm_leads l where l.organization_id = p_org and l.id = i.alvo_id
                                     and l.pipeline_id = (v_tarefa.mandato ->> 'pipeline_id')::uuid))), false) then
      raise exception 'trabalhadores_fora_do_mandato';
    end if;
    v_situacao := 'aprovada';
    update public.trabalhadores_itens set situacao = 'excluido'
     where organization_id = p_org and proposta_id = p_proposta and id = any(v_excluidos);
  elsif p_por_mandato then
    raise exception 'trabalhadores_fora_do_mandato';
  elsif p_decisao = 'rejeitar' then
    v_situacao := 'rejeitada';
  elsif p_decisao = 'pedir_ajuste' then
    if btrim(coalesce(p_comentario, '')) = '' then raise exception 'trabalhadores_texto_vazio'; end if;
    v_situacao := 'ajuste_pedido';
  else
    raise exception 'trabalhadores_decisao_invalida';
  end if;

  update public.trabalhadores_propostas
     set situacao = v_situacao, valida_ate = case v_situacao when 'aprovada' then now() + interval '72 hours' else valida_ate end
   where organization_id = p_org and id = p_proposta returning valida_ate into v.valida_ate;
  insert into public.trabalhadores_decisoes
      (organization_id, proposta_id, decisao, impressao, autor, papel, por_mandato, itens_excluidos, comentario, valida_ate)
    values (p_org, p_proposta, p_decisao, p_impressao, p_autor,
      (select role::text from public.user_organizations where organization_id = p_org and user_id = p_autor and revoked_at is null limit 1),
      coalesce(p_por_mandato, false), v_excluidos, nullif(btrim(p_comentario), ''),
      case v_situacao when 'aprovada' then v.valida_ate end);
  perform public.fn_trabalhadores_evento(p_org, v_tarefa.id, null, 'proposta_decidida',
    case when p_por_mandato then 'servidor' else 'pessoa' end, p_autor,
    jsonb_build_object('proposta_id', p_proposta, 'decisao', p_decisao, 'por_mandato', coalesce(p_por_mandato, false),
                       'excluidos', cardinality(v_excluidos)));
  if v_situacao = 'ajuste_pedido' then
    perform public.fn_trabalhadores_comentar(p_org, v_tarefa.id, 'pedido_de_ajuste', p_comentario, p_autor, null, null, null);
  else
    perform public.fn_trabalhadores_assentar(p_org, v_tarefa.id, p_autor);
  end if;
  -- Quem testava esta proposta em outra tarefa não tem mais o que esperar.
  for v in
    select distinct t.id from public.trabalhadores_tarefas t
      join public.trabalhadores_eventos e on e.organization_id = t.organization_id and e.tarefa_id = t.id
      join public.trabalhadores_ensaios n on n.organization_id = e.organization_id and n.id::text = e.dados ->> 'ensaio_id'
     where t.organization_id = p_org and t.raiz_id = v_tarefa.raiz_id and t.id <> v_tarefa.id
       and e.tipo = 'ensaio_iniciado' and e.dados ->> 'volta' = 'true' and n.proposta_id = p_proposta order by t.id
  loop
    perform public.fn_trabalhadores_assentar(p_org, v.id);
  end loop;
  return v_situacao;
end;
$f$;
revoke execute on function public.fn_trabalhadores_decidir(uuid, uuid, text, text, uuid, uuid[], text, boolean) from public, anon, authenticated;
grant execute on function public.fn_trabalhadores_decidir(uuid, uuid, text, text, uuid, uuid[], text, boolean) to service_role;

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
