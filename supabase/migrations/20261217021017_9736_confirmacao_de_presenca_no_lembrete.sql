-- manifest: **O lembrete de agendamento pode perguntar presença com dois botões e a resposta vira dado no compromisso (#5147).** `calendar_event_types.reminder_confirm_presence` (default `false`) liga a pergunta por tipo de atendimento; `calendar_appointments.presence_confirmation` guarda o estado (`sem_resposta` → `aguardando` → `confirmada`/`recusada`) e `presence_confirmation_at` a hora da resposta. Separado de `status`: presença não cancela o compromisso. Coluna nova em tabela existente, com default seguro; nenhum dado antigo muda e o interruptor nasce desligado.
-- 9736 — confirmação de presença no lembrete (#5147)

alter table public.calendar_event_types
  add column if not exists reminder_confirm_presence boolean not null default false;

comment on column public.calendar_event_types.reminder_confirm_presence is
  '#5147: o lembrete deste tipo sai com os botões de confirmação de presença ("Confirmo" / "Não vou poder ir"). Desligado de fábrica.';

alter table public.calendar_appointments
  add column if not exists presence_confirmation text not null default 'sem_resposta';

alter table public.calendar_appointments
  add column if not exists presence_confirmation_at timestamptz;

alter table public.calendar_appointments
  drop constraint if exists calendar_appointments_presence_confirmation_check;

alter table public.calendar_appointments
  add constraint calendar_appointments_presence_confirmation_check
  check (presence_confirmation in ('sem_resposta', 'aguardando', 'confirmada', 'recusada'));

comment on column public.calendar_appointments.presence_confirmation is
  '#5147: resposta do cliente ao lembrete — sem_resposta (padrão), aguardando (lembrete com botões saiu), confirmada, recusada. Presença ≠ status do compromisso.';

comment on column public.calendar_appointments.presence_confirmation_at is
  '#5147: instante em que o cliente respondeu ao lembrete de presença.';
