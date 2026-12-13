-- manifest: **O envio pela tela ganha sinal de ritmo para conversas novas (#5893).** O freio anti-ban só existia para token, e a tela não media nada: uma equipe de 13 pessoas no mesmo número abriu 81 conversas novas num dia e 29 numa hora, o WhatsApp restringiu o número e ninguém foi avisado. `messages.abre_conversa` (boolean not null default **false**) marca a PRIMEIRA mensagem de uma conversa sem mensagem anterior — a régua que vale para toda origem, tela, token, MCP e IA, porque a marca é escrita na gravação (`sendMessageHandler`), não no caminho de quem chamou; resposta nunca marca, porque a mensagem recebida já está na conversa antes dela. O índice parcial `messages_conversa_nova_por_conexao_idx` serve a única leitura que existe (contagem por conexão nas janelas móveis de 1h e 24h). `channel_knobs.conversas_novas_por_hora`/`conversas_novas_por_dia` (NULL = default do motor em `lib/agent-engine/pacing/defaults.ts`) deixam cada conexão ajustar o próprio limite sem tabela nova. **Sem backfill de propósito:** a janela é móvel, então a coluna se enche sozinha em 24h, e reescrever `messages` inteira na atualização de uma instalação grande travaria o `update.sh` por um aviso que ainda não existia. Nada bloqueia envio: o sinal é lido pela tela e só acende uma faixa. Idempotente; espelho no apêndice do `baseline.sql`.
-- 9701 — conversa nova marcada na gravação, para o sinal de ritmo do atendente (#5893).
--
-- Três colunas e um índice, nenhuma função: não há grant a revogar nem
-- SECURITY DEFINER novo. O espelho no apêndice do baseline entra antes da
-- VARREDURA anon, como todo bloco novo.
--
-- Por que `abre_conversa` e não `pacing_ledger.abordagem` (que já existe desde a
-- 9455): o ledger só é escrito por quem passa pelo `before_send` do motor, e a
-- tela não passa — era exatamente o envio da tela que estourou o número da
-- issue. A marca na mensagem responde "esta conversa nascia agora?" para todo
-- envio, inclusive token e MCP, e é a mesma conta que a faixa de atenção lê.
alter table public.messages
  add column if not exists abre_conversa boolean not null default false;

comment on column public.messages.abre_conversa is
  'true = PRIMEIRA mensagem de uma conversa sem mensagem anterior (#5893). É a régua do aviso de ritmo por conexão; não bloqueia envio nenhum. Resposta nunca marca (a conversa já tinha a mensagem recebida). Sem backfill: a janela do aviso é móvel e se enche sozinha.';

-- A única leitura que existe é `count(*) where abre_conversa and sent_at >= X`
-- por conexão, nas janelas móveis de 1h e 24h. Índice PARCIAL porque a linha
-- marcada é a minoria da tabela: sem o predicado, ele carregaria o histórico
-- inteiro de mensagens para servir a uma contagem de aviso.
create index if not exists messages_conversa_nova_por_conexao_idx
  on public.messages (organization_id, channel_session_id, sent_at)
  where abre_conversa;

-- O limite por conexão. NULL = default do degrau em `CONVERSAS_NOVAS`
-- (`lib/agent-engine/pacing/defaults.ts`): 5/h e 20/dia em aquecimento, 15/h e
-- 60/dia formado. Numerar aqui seria a segunda fonte para o mesmo número.
alter table public.channel_knobs
  add column if not exists conversas_novas_por_hora integer,
  add column if not exists conversas_novas_por_dia integer;

comment on column public.channel_knobs.conversas_novas_por_hora is
  'Limite de conversas NOVAS por hora (janela móvel) que acende a faixa de atenção no inbox (#5893). NULL = default do degrau de aquecimento em CONVERSAS_NOVAS. Avisa, nunca bloqueia.';

comment on column public.channel_knobs.conversas_novas_por_dia is
  'Limite de conversas NOVAS nas últimas 24h que acende a faixa de atenção no inbox (#5893). NULL = default do degrau de aquecimento em CONVERSAS_NOVAS. Avisa, nunca bloqueia.';

-- Sanidade: zero ou negativo não é "desligado", é valor sem sentido — o leitor
-- cai no default (limiteValido) e o banco recusa a gravação em vez de guardar
-- um número que ninguém sabe explicar.
do $conversas_novas_limites$ begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'channel_knobs_conversas_novas_por_hora_check'
       and conrelid = 'public.channel_knobs'::regclass
  ) then
    alter table public.channel_knobs
      add constraint channel_knobs_conversas_novas_por_hora_check
      check (conversas_novas_por_hora is null or conversas_novas_por_hora > 0);
  end if;
  if not exists (
    select 1 from pg_constraint
     where conname = 'channel_knobs_conversas_novas_por_dia_check'
       and conrelid = 'public.channel_knobs'::regclass
  ) then
    alter table public.channel_knobs
      add constraint channel_knobs_conversas_novas_por_dia_check
      check (conversas_novas_por_dia is null or conversas_novas_por_dia > 0);
  end if;
end $conversas_novas_limites$;
