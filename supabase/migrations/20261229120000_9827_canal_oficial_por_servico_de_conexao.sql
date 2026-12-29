-- manifest: **O canal oficial pode nascer de um serviço de conexão.** `channel_sessions.meta_connection_origin` passa a aceitar `easycoexistence`: o número foi conectado num serviço que é Tech Provider da Meta e o token veio pela API dele. Além de rótulo, a origem é o que faz o webhook aceitar a assinatura do serviço naquele número. Só o CHECK e o comentário mudam: nenhuma linha é alterada, e o gatilho que reserva a coluna ao servidor (9328) já a cobre. A opção nasce desligada (módulo `conexao_por_servico`).

alter table public.channel_sessions
  drop constraint if exists channel_sessions_meta_connection_origin_check;
alter table public.channel_sessions
  add constraint channel_sessions_meta_connection_origin_check
  check (
    meta_connection_origin is null
    or meta_connection_origin in ('embedded_signup', 'token_manual', 'easycoexistence')
  );

comment on column public.channel_sessions.meta_connection_origin is
  'De onde nasceu a conexão oficial (#4074): embedded_signup | token_manual | easycoexistence (serviço de conexão, 9827). Nulo = linha anterior à 9328, que só podia ter vindo do formulário.';

notify pgrst, 'reload schema';
