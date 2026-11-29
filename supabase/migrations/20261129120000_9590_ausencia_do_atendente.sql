-- manifest: Ausência com motivo do atendente (status online / ausente / offline, no modelo do Umbler Talk). `attendant_availability.pause_reason` (texto curto, 1–80) e `paused_at`. Coerência garantida no banco por gatilho BEFORE (não por cada escritor): ligar o plantão (`is_available = true`) apaga a ausência; gravar motivo DESLIGA o plantão — ausente não recebe conversa, pela mesma régua que já existe (`estaDePlantao`). Nenhum leitor de `is_available` muda. NULL = comportamento de hoje. Gatilho não faz HTTP.
alter table public.attendant_availability
  add column if not exists pause_reason text,
  add column if not exists paused_at timestamptz;

-- Dado torto antes da constraint (auto-curativo): motivo em branco vira nulo.
update public.attendant_availability
   set pause_reason = null, paused_at = null
 where pause_reason is not null and char_length(btrim(pause_reason)) = 0;

alter table public.attendant_availability
  drop constraint if exists attendant_availability_pause_reason_check;
alter table public.attendant_availability
  add constraint attendant_availability_pause_reason_check
  check (pause_reason is null or char_length(btrim(pause_reason)) between 1 and 80);

create or replace function public.fn_attendant_availability_pause_coherence()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Regras, em ordem:
  --   1. sem motivo → não há ausência (paused_at nulo);
  --   2. o plantão foi LIGADO nesta escrita (false → true) → a pessoa voltou:
  --      a ausência acaba, sem ela precisar limpar o motivo;
  --   3. com motivo em qualquer outro caso → ausente: plantão desligado.
  if new.pause_reason is null then
    new.paused_at := null;
    return new;
  end if;
  new.pause_reason := btrim(new.pause_reason);
  if tg_op = 'UPDATE' and new.is_available and not old.is_available then
    new.pause_reason := null;
    new.paused_at := null;
    return new;
  end if;
  -- Ausente com motivo: fora do plantão. O carimbo é de quando a ausência
  -- começou — trocar só o motivo não reinicia o relógio.
  new.is_available := false;
  if tg_op = 'INSERT' or old.pause_reason is null then
    new.paused_at := clock_timestamp();
  else
    new.paused_at := coalesce(old.paused_at, clock_timestamp());
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_attendant_availability_pause_coherence() from public, anon, authenticated;

drop trigger if exists trg_attendant_availability_pause_coherence on public.attendant_availability;
create trigger trg_attendant_availability_pause_coherence
before insert or update on public.attendant_availability
for each row
execute function public.fn_attendant_availability_pause_coherence();

comment on column public.attendant_availability.pause_reason is
  'Motivo da ausência (migration 9590): não nulo = atendente AUSENTE, fora do plantão. Ligar is_available apaga o motivo (gatilho trg_attendant_availability_pause_coherence).';
comment on column public.attendant_availability.paused_at is
  'Quando a ausência atual começou (migration 9590). Nulo fora de ausência.';

notify pgrst, 'reload schema';
