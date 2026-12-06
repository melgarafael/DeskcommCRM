-- manifest: **Horário próprio por dia da semana na janela do número (#5716).** `window_start_hour`/`window_end_hour` são UM par para todos os dias, então abrir o sábado até as 14h exigia encurtar a semana inteira — ou trocar os valores no banco por cron, fora do CRM. `channel_knobs.horario_por_dia` (jsonb, NULL = par único) guarda `{"6":{"inicio":8,"fim":14}}`; dia ausente continua usando o par de sempre, então nenhuma linha existente muda de comportamento e não há backfill. A coluna vale para a janela de DISPARO (prospecção, massa, retomada e lembrete); a janela de RESPOSTA (#0495) segue com o par único dela. Column + CHECK de "é objeto" num bloco `DO` idempotente (reaplicável pelo `update.sh`); o shape campo a campo é validado no load (`parseHorarioPorDia`), que falha fechado para o par único.

-- 9662: horário por dia na janela do número.
--
-- ─── O defeito ─────────────────────────────────────────────────────────────
--
-- A janela do número (`channel_knobs.window_*_hour`) é um par só para todos os
-- dias. Quem precisa de sábado 8h–14h e seg–sex 8h–20h abre o sábado até as 20h
-- (tarde demais para abordar) ou encurta a semana inteira. A janela do número
-- também governa os lembretes (`followup_turn`), então o sábado dos lembretes
-- fica preso ao horário da semana.
--
-- ─── Por que jsonb e não 14 colunas ────────────────────────────────────────
--
-- O formato já está no pedido da issue (`horario_por_dia`), e a janela da
-- CAMPANHA usa o mesmo shape dentro de `config`. Dia ausente = par de sempre:
-- retrocompatível por construção, sem backfill e sem reescrever escolha de
-- ninguém. O CHECK do banco garante só "é objeto" (a mesma régua de
-- `spinning_knobs`/`health_knobs`); chave e horas são validadas no load
-- (`parseHorarioPorDia`), que descarta shape inválido em favor do par único —
-- nunca exceção no caminho de envio, nunca fila parada em silêncio.
do $horario_por_dia$
begin
  alter table public.channel_knobs
    add column if not exists horario_por_dia jsonb;

  alter table public.channel_knobs
    drop constraint if exists channel_knobs_horario_por_dia_is_object;
  alter table public.channel_knobs
    add constraint channel_knobs_horario_por_dia_is_object
    check (horario_por_dia is null or jsonb_typeof(horario_por_dia) = 'object');
end $horario_por_dia$;

comment on column public.channel_knobs.horario_por_dia is
  'Horário próprio por dia da semana na janela de DISPARO: {"6":{"inicio":8,"fim":14}} (0=domingo … 6=sábado). Dia ausente usa window_start_hour/window_end_hour — o formato antigo. Vale para prospecção, disparo em massa, retomada e lembrete; a janela de RESPOSTA segue com o par único dela. Shape validado no load; inválido = par único.';
