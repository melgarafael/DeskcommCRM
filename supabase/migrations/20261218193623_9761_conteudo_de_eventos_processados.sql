-- manifest: **Eventos internos processados têm o conteúdo esvaziado após 14 dias; a linha fica.** `fn_esvaziar_conteudo_de_eventos_processados` tira do `payload` de `event_log` já processado (`done`/`dead`) as chaves de conteúdo (`body_preview`, `phone_number`, `peer_phone`, `contact`, `text`, `author_id`, `author_username`, `title`) e reduz o evento antigo de pedido da Loja Integrada aos identificadores. Chamada em lotes pelo cron `data-retention`. A linha nunca é apagada: o `event_log` é o livro-razão de idempotência dos gatilhos de tempo, e as chaves que eles conferem (`rule_id`, `ancora`, `data_alvo`...) ficam. Prazo fixo de 14 dias, piso no corpo. Função nova, `security definer`, revogada de public/anon/authenticated.

-- O CONTEÚDO DE EVENTO PROCESSADO TEM PRAZO; A LINHA, NÃO.
--
-- `app/api/v1/cron/data-retention/route.ts` deixa o `event_log` fora das podas
-- de propósito: ele é o livro-razão de idempotência dos gatilhos de tempo, e
-- apagar linha reenviaria WhatsApp. Esta função respeita isso — não apaga
-- nada. Ela ESVAZIA, como a poda do arquivo de webhooks
-- (`lib/channels/retencao-do-arquivo.ts`) e a identidade do clique (9681):
--
--   * só evento já processado (`done`/`dead`) — o pendente ainda vai ser lido;
--   * só depois de 14 dias — a janela em que o reenvio de uma automação ainda
--     encontra o evento inteiro;
--   * só as chaves de conteúdo. As que os crons conferem para não disparar
--     duas vezes (`rule_id`, `ancora`, `ano_do_aniversario`, `data_alvo`,
--     `reserva_id`, `valor`) não estão na lista;
--   * `channel_session.status_changed` fica de fora: o histórico de quedas
--     (`lib/channels/historico/quedas.ts`) lê o número do canal da época;
--   * o evento de pedido da Loja Integrada emitido antes de a rota passar a
--     mandar só o ponteiro para `webhook_events_log` é reduzido aos
--     identificadores (`webhook_event_log_id`, `pedido_id`).
--
-- O UPDATE repete o predicado de idade e de estado: a linha pode mudar
-- enquanto espera o lock.

create or replace function public.fn_esvaziar_conteudo_de_eventos_processados(
  p_retencao_dias int default null,
  p_limite int default null
) returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_dias int := greatest(coalesce(p_retencao_dias, 14), 14);
  v_limite int := least(greatest(coalesce(p_limite, 1000), 1), 10000);
  v_chaves text[] := array['body_preview','phone_number','peer_phone','contact','text','author_id','author_username','title'];
  v_ids text[] := array['webhook_event_log_id','pedido_id'];
  v_esvaziadas int;
begin
  with vencidos as (
    select id
      from public.event_log e
     where e.status in ('done','dead')
       and e.created_at < now() - make_interval(days => v_dias)
       and e.event_type <> 'channel_session.status_changed'
       and jsonb_typeof(e.payload) = 'object'
       and (e.payload ?| v_chaves
            or (e.entity_kind = 'loja_integrada_webhook' and e.payload - v_ids <> '{}'::jsonb))
     order by e.created_at
     limit v_limite
  )
  update public.event_log e
     set payload = case
           when e.entity_kind = 'loja_integrada_webhook' then
             jsonb_strip_nulls(jsonb_build_object(
               'webhook_event_log_id', e.payload->>'webhook_event_log_id',
               'pedido_id', coalesce(e.payload->>'pedido_id', e.payload->>'id',
                                     e.payload#>>'{data,id}', e.payload#>>'{pedido,id}')))
           else e.payload - v_chaves
         end
    from vencidos v
   where e.id = v.id
     and e.status in ('done','dead')
     and e.created_at < now() - make_interval(days => v_dias);
  get diagnostics v_esvaziadas = row_count;
  return v_esvaziadas;
end;
$$;
revoke all     on function public.fn_esvaziar_conteudo_de_eventos_processados(int,int) from public;
revoke execute on function public.fn_esvaziar_conteudo_de_eventos_processados(int,int) from anon;
revoke execute on function public.fn_esvaziar_conteudo_de_eventos_processados(int,int) from authenticated;
grant  execute on function public.fn_esvaziar_conteudo_de_eventos_processados(int,int) to service_role;
