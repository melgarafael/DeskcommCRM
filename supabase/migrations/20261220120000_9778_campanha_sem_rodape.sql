-- manifest: **A campanha de prospecção pode sair sem a frase de saída (#5819).** `prospecting_campaigns` ganha `sem_rodape boolean not null default false`: desligada (o padrão, inclusive para toda campanha que já existia), a abordagem continua exigindo a saída na 1ª/2ª mensagem como hoje; ligada, a montagem não recebe o rodapé "responda PARAR" nem o texto próprio e a abertura deixa de ser "só cumprimenta". Não mexe em teto diário, intervalo, anti-repetição nem na detecção de parar/sair (`lib/opt-out/deteccao.ts`), que seguem valendo. A coluna acompanha `config->>'sem_rodape'`; default preserva o comportamento anterior sem backfill.
alter table public.prospecting_campaigns
  add column if not exists sem_rodape boolean not null default false;

comment on column public.prospecting_campaigns.sem_rodape is
  'Quando true, a abordagem sai SEM a frase de saída ("responda PARAR") e o texto próprio de saída; padrão false mantém o comportamento anterior. Teto diário, intervalo, anti-repetição e detecção de PARAR/SAIR não mudam.';
