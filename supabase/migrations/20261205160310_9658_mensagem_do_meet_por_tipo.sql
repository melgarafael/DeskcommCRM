-- 9658 — A MENSAGEM DO LINK DO MEET MORA NO TIPO DE AGENDAMENTO (issue #5062)
-- manifest: adiciona meeting_delivery_body e meeting_rescheduled_body ao tipo de agendamento, para a entrega e a remarcação do Meet deixarem de usar frase fixa.
--
-- A entrega do link do Google Meet monta "Sua reunião está marcada para …" no
-- TypeScript (`lib/agenda/texto-do-compromisso.ts`), e não havia campo nenhum
-- para trocar a frase. Quem atende "diagnóstico rápido" recebia "reunião" e
-- contradizia o vocabulário que o agente acabou de usar na conversa; o fuso
-- técnico "(America/Sao_Paulo)" também não é informação para o cliente final.
--
-- DIRC: a frase é do MOLDE (`calendar_event_types`), não do compromisso marcado.
-- Mudar o texto do tipo não reescreve o que já saiu. NULL = a frase de fábrica,
-- o comportamento anterior, zero backfill.
--
-- `meeting_rescheduled_body` existe separado porque repetir a frase de primeiro
-- envio numa remarcação, com outra data, faz o cliente achar que o sistema
-- errou. Vazio/NULL cai na frase de remarcação de hoje.
--
-- Aditiva e nullable. Nenhuma linha atual passa a violar nada.

alter table public.calendar_event_types
  add column if not exists meeting_delivery_body text,
  add column if not exists meeting_rescheduled_body text;

comment on column public.calendar_event_types.meeting_delivery_body is
  'Texto da entrega do link do Meet (primeiro envio). NULL = a frase de fábrica. Variáveis {{data}}, {{hora}}, {{dia_da_semana}}, {{quando}}, {{link}}, {{fuso}}.';

comment on column public.calendar_event_types.meeting_rescheduled_body is
  'Texto da entrega do link do Meet quando o horário muda. NULL = a frase de remarcação de fábrica. Variáveis {{data}}, {{hora}}, {{dia_da_semana}}, {{quando}}, {{link}}, {{fuso}}.';
