-- manifest: **A escrita da janela de pausa só vale se o canal ainda estiver no estado que a rodada leu.** A rodada lê `id, metadata` de todos os canais uma vez e decide a elegibilidade sobre essa cópia; `fn_definir_pausa_de_canal` grava conferindo só organização, canal e `archived_at`. Se o operador pausa à mão entre a leitura e a escrita, a agenda toma posse da pausa manual (ou a sobrescreve) e o canal é religado no fim da janela. `fn_definir_pausa_de_canal_condicional` trava a linha (`for no key update`), confere o estado de AGORA contra o esperado pela rodada e só então delega para a `fn_definir_pausa_de_canal` (intacta): devolve 1 quando gravou, 0 quando o canal não existe/foi arquivado e -1 quando o estado mudou desde a leitura. A pausa manual (`fn_definir_canal_desativado`) continua sem condição. Só `service_role`. Baseline INSTALL/UPDATE idempotente.
-- 9710 — a pausa/retomada da agenda confere o estado de AGORA na linha do canal.
--
-- Por que um invólucro e não um parâmetro novo na 0626: outra lista de
-- argumentos criaria uma sobrecarga ao lado da função de 5 argumentos, e o
-- caminho manual (`fn_definir_canal_desativado`) tem de seguir chamando a peça
-- de hoje sem condição. O invólucro é chamado SÓ pelo cron.
--
-- Contrato de retorno:
--   1  = gravou (a delegação devolveu 1);
--   0  = canal não existe ou foi arquivado na corrida;
--  -1  = o estado mudou desde a leitura — nada foi escrito.
--
-- A conferência é a mesma das réguas puras (`canalElegivelParaPausa` /
-- `canalElegivelParaRetomada`): só o booleano `true` desliga; na retomada e na
-- passagem de posse, `disabled_by` e `disabled_schedule_id` ainda têm de ser os
-- da janela que está terminando. Os esperados de origem/agenda só são exigidos
-- quando vêm preenchidos (a pausa só precisa saber que o canal está ligado).

create or replace function public.fn_definir_pausa_de_canal_condicional(
  p_org uuid,
  p_canal uuid,
  p_desativado boolean,
  p_origem text,
  p_agenda uuid,
  p_disabled_esperado boolean,
  p_origem_esperada text,
  p_agenda_esperada uuid
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_metadata jsonb;
begin
  if p_disabled_esperado is null then
    raise exception 'estado esperado do canal inválido' using errcode = '22023';
  end if;

  -- Trava a linha ANTES de conferir. A leitura da rodada é uma cópia; o que
  -- vale é a linha de AGORA, e ninguém escreve nela entre a conferência e a
  -- delegação (as duas rodam na mesma transação).
  select metadata
    into v_metadata
    from public.channel_sessions
   where organization_id = p_org
     and id = p_canal
     and archived_at is null
   for no key update;

  if not found then
    return 0;
  end if;

  -- Leitura estrita, a mesma de `canalDesativado`: ausente/nulo/outro valor =
  -- ligado. Só o booleano `true` conta como desligado.
  if (coalesce(v_metadata -> 'disabled', 'false'::jsonb) = 'true'::jsonb) is distinct from p_disabled_esperado then
    return -1;
  end if;

  -- Pausado, a origem diz de QUEM é a pausa. Sem ela, a retomada de fim de
  -- janela não distingue a pausa manual feita no meio (o defeito desta issue).
  if p_disabled_esperado then
    if p_origem_esperada is not null
       and (v_metadata ->> 'disabled_by') is distinct from p_origem_esperada then
      return -1;
    end if;

    if p_agenda_esperada is not null
       and (v_metadata ->> 'disabled_schedule_id') is distinct from p_agenda_esperada::text then
      return -1;
    end if;
  end if;

  -- O corpo e a assinatura da 0626 ficam INTACTOS: o caminho manual continua
  -- delegando nela sem condição; aqui ela só é chamada quando o estado confere.
  return public.fn_definir_pausa_de_canal(p_org, p_canal, p_desativado, p_origem, p_agenda);
end;
$$;

revoke execute on function public.fn_definir_pausa_de_canal_condicional(uuid, uuid, boolean, text, uuid, boolean, text, uuid)
  from public, anon, authenticated;
grant execute on function public.fn_definir_pausa_de_canal_condicional(uuid, uuid, boolean, text, uuid, boolean, text, uuid)
  to service_role;

notify pgrst, 'reload schema';
