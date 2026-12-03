-- manifest: **Mensagens do aparelho a ignorar, por canal.** Cria `fn_configurar_mensagens_do_aparelho_ignoradas`, a gravação atômica de `channel_sessions.metadata.mensagens_do_aparelho_ignoradas` (lista de `{texto, modo: contem|regex}`): fala de saída do celular cujo texto casa com uma entrada não pausa a IA e é gravada como `automation`. Sem DDL de tabela e sem backfill: chave ausente = lista vazia, o comportamento de hoje.
--
-- ─── Por quê ───────────────────────────────────────────────────────────────
--
-- Todo `fromMe` que não é eco entra como `external_device` e pausa a IA
-- (`pausarIaPorAtendimentoManual`). Um celular ligado a outro sistema, que manda
-- um aviso automático segundos depois da 1ª mensagem do contato, calava a IA antes
-- de ela responder. O caso, o desenho e o motivo de `automation` estão em
-- lib/channels/mensagens-do-aparelho-ignoradas.ts.
--
-- ─── A gravação ────────────────────────────────────────────────────────────
--
-- RPC atômica (mesmo padrão de `fn_configurar_pre_go_live_canal`): troca só esta
-- chave do metadata, sem leitura-modificação-escrita no app que pisaria nas demais.
-- `security invoker` + `revoke` das DUAS origens (`public` e `anon`) + `authenticated`:
-- só o backend (service role) chama.

create or replace function public.fn_configurar_mensagens_do_aparelho_ignoradas(
  p_org uuid,
  p_canal uuid,
  p_lista jsonb
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_linhas integer;
begin
  -- Os tetos (20 entradas, 300 caracteres) são os mesmos de
  -- lib/channels/mensagens-do-aparelho-ignoradas.ts. A validade da REGEX não é
  -- conferida aqui: o dialeto do Postgres difere do do JavaScript, que é quem
  -- executa o padrão — quem a recusa é a gravação pelo app.
  if p_lista is null
     or jsonb_typeof(p_lista) <> 'array'
     or jsonb_array_length(p_lista) > 20 then
    raise exception 'lista de mensagens do aparelho a ignorar inválida' using errcode = '22023';
  end if;

  if exists (
    select 1
      from jsonb_array_elements(p_lista) as e(item)
     where jsonb_typeof(e.item) <> 'object'
        or jsonb_typeof(e.item -> 'texto') is distinct from 'string'
        or char_length(btrim(e.item ->> 'texto')) not between 1 and 300
        or coalesce(e.item ->> 'modo', '') not in ('contem', 'regex')
  ) then
    raise exception 'entrada de mensagem do aparelho a ignorar inválida' using errcode = '22023';
  end if;

  update public.channel_sessions
     set metadata = jsonb_set(
       coalesce(metadata, '{}'::jsonb),
       '{mensagens_do_aparelho_ignoradas}',
       p_lista,
       true
     )
   where organization_id = p_org
     and id = p_canal
     and archived_at is null;

  get diagnostics v_linhas = row_count;
  return v_linhas;
end;
$$;

revoke execute on function public.fn_configurar_mensagens_do_aparelho_ignoradas(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.fn_configurar_mensagens_do_aparelho_ignoradas(uuid, uuid, jsonb)
  to service_role;

notify pgrst, 'reload schema';
