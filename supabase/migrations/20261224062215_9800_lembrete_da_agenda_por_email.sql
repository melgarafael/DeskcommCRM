-- manifest: **O lembrete da agenda pode sair por e-mail quando não dá pelo WhatsApp.** Coluna `calendar_event_types.reminder_email_enabled`, desligada de fábrica: ligada na tela do tipo de agendamento, o cron `agenda-reminder` manda o lembrete ao e-mail do contato quando a organização não tem canal que possa enviar, ou quando o contato não tem telefone. Nunca envia pelos dois. Atualizar o sistema não muda quem recebe o quê: alguém precisa ligar.

alter table public.calendar_event_types
  add column if not exists reminder_email_enabled boolean not null default false;

comment on column public.calendar_event_types.reminder_email_enabled is
  'true = quando o lembrete não pode sair por mensagem (sem canal que envie, ou contato sem telefone), o cron agenda-reminder o manda ao e-mail do contato, com o mesmo texto. Desligado de fábrica (migration 9800).';

notify pgrst, 'reload schema';
