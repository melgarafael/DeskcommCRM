-- manifest: **A escrita parcial em `conversations.metadata` passa a ter um caminho só: `fn_conversation_patch`.** Cada módulo gravava o objeto INTEIRO a partir da cópia que tinha lido, e a última escrita apagava a chave do vizinho — "IA com o dono" sumia quando o setor trocava, e o inverso também. A função mergeia só as chaves que o chamador nomeia, remove só as que ele nomeia e leva junto as colunas que andam com a chave, na MESMA instrução; `security invoker`, para a RLS de quem chama continuar valendo. Baseline INSTALL/UPDATE idempotente.
-- 9715 — a chave no lugar do objeto: escrita parcial em conversations.metadata.
--
-- O defeito (issue #6122), medido:
--   • `definirSetorDaConversa` lia `metadata` e gravava `{ ...metadata, setor_origem }`
--     junto com `sector_id`. Se alguém ligasse "IA com o dono" entre a leitura e a
--     escrita, `ai_com_dono` sumia — a rota confirmava o modo, e o setor o apagava;
--   • a rota `ia-com-dono` fazia o mesmo ao contrário (regravava `setor_origem`
--     antigo por cima do setor novo);
--   • e o mesmo formato existe em menu, ouvidoria, handoff técnico e retomada.
--
-- O PostgREST não mergeia jsonb num PATCH, então "gravar só a chave" precisa de
-- SQL. A forma aqui é UMA função para todos os módulos — no molde que a 9692 e a
-- 9698 já usam (`metadata || jsonb_build_object(...)`, com o caso do metadata que
-- não é objeto) —, e não uma por módulo: o que muda entre eles é só QUAIS chaves
-- e QUAIS colunas andam juntas.
--
-- ─── O que a função garante ──────────────────────────────────────────────────
--
--   1. Só as chaves de `p_metadata_set` são gravadas; as outras continuam como
--      estão AGORA no banco (não como estavam na cópia de quem chamou). É isso
--      que impede o módulo A de desfazer o módulo B;
--   2. `p_metadata_remove` remove as chaves nomeadas — desligar "IA com o dono"
--      continua APAGANDO a chave, nunca gravando `false`;
--   3. `p_columns` grava colunas da própria conversa na MESMA instrução do
--      metadata (`sector_id` e `bot_silenced_until` hoje): a marca e a coluna
--      não podem andar separadas;
--   4. `p_expect` é a condição sobre o que foi LIDO: a linha só é tocada se
--      essas colunas ainda tiverem aquele valor. É o que mantém a limpeza do
--      setor condicionada ao setor que ela viu;
--   5. `security invoker` + RLS: a escrita vale para quem chamou, como o PATCH
--      direto que ela substitui. Não é um atalho de privilégio.
--
-- Devolve a LINHA nova (jsonb) ou NULL quando nenhuma linha casou — quem chama
-- distingue "gravou" de "alguém mudou antes de mim".
--
-- O que a função NÃO faz: conferir regra de produto. Quem decide se pode
-- sobrescrever o setor manual, se a conversa está encerrada ou se o contato veta
-- a IA continua sendo o chamador, com a cópia que ele leu. Aqui mora só a FORMA
-- da escrita.

create or replace function public.fn_conversation_patch(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_metadata_set jsonb default '{}'::jsonb,
  p_metadata_remove jsonb default '[]'::jsonb,
  p_columns jsonb default '{}'::jsonb,
  p_expect jsonb default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_invalidas text;
  v_colunas text;
  v_condicao text;
  v_valores jsonb;
  v_remover text[];
  v_linha jsonb;
begin
  if p_metadata_set is null or jsonb_typeof(p_metadata_set) <> 'object' then
    raise exception 'metadata_a_gravar_precisa_ser_objeto' using errcode = 'PT400';
  end if;
  if p_metadata_remove is null or jsonb_typeof(p_metadata_remove) <> 'array' then
    raise exception 'metadata_a_remover_precisa_ser_lista' using errcode = 'PT400';
  end if;
  if p_columns is null or jsonb_typeof(p_columns) <> 'object' then
    raise exception 'colunas_precisam_ser_objeto' using errcode = 'PT400';
  end if;
  if p_expect is not null and jsonb_typeof(p_expect) <> 'object' then
    raise exception 'condicao_precisa_ser_objeto' using errcode = 'PT400';
  end if;

  -- O nome que vem no jsonb só vale se for COLUNA desta tabela. `metadata` entra
  -- por `p_metadata_set`, e `id`/`organization_id` dizem QUAL linha é — nunca são
  -- valor a gravar. Qualquer outro nome é recusado aqui, e não ignorado:
  -- `jsonb_populate_record` descartaria a chave desconhecida em silêncio, e
  -- silêncio neste ponto é escrita que não aconteceu.
  select string_agg(chave, ', ' order by chave)
    into v_invalidas
    from jsonb_object_keys(p_columns || coalesce(p_expect, '{}'::jsonb)) as chave
   where chave in ('id', 'organization_id', 'metadata')
      or not exists (
           select 1
             from pg_catalog.pg_attribute a
            where a.attrelid = 'public.conversations'::regclass
              and a.attname = chave
              and a.attnum > 0
              and not a.attisdropped
         );
  if v_invalidas is not null then
    raise exception 'coluna_nao_permitida_no_patch_da_conversa'
      using errcode = 'PT400', detail = v_invalidas;
  end if;

  -- A coluna pode ser gravada E condicionada na MESMA chamada — é o
  -- compare-and-set da limpeza do setor ("zera onde ainda está o setor que eu
  -- li"). Por isso os dois jsonbs ficam em registros SEPARADOS: um valor só para
  -- os dois lados gravaria o valor da condição no lugar do valor novo.
  v_valores := p_columns;

  select string_agg(format('%1$I = p.%1$I', chave), ', ' order by chave)
    into v_colunas
    from jsonb_object_keys(p_columns) as chave;

  select string_agg(format('and c.%1$I is not distinct from e.%1$I', chave), ' ' order by chave)
    into v_condicao
    from jsonb_object_keys(coalesce(p_expect, '{}'::jsonb)) as chave;

  select coalesce(array_agg(chave), '{}'::text[])
    into v_remover
    from jsonb_array_elements_text(p_metadata_remove) as chave;

  -- `$1`/`$6` são os dois jsonbs de coluna (gravar e exigir) — cada um lido no
  -- seu registro, para o cast por tipo morar no banco; `$2` é o merge do
  -- metadata e `$3` as chaves que saem.
  execute format(
    $sql$
    update public.conversations c
       set %s
           metadata = ((case when jsonb_typeof(c.metadata) = 'object' then c.metadata else '{}'::jsonb end)
                        || $2::jsonb) - $3::text[]
      from jsonb_populate_record(null::public.conversations, $1::jsonb) p,
           jsonb_populate_record(null::public.conversations, $6::jsonb) e
     where c.id = $4
       and c.organization_id = $5
       %s
    returning to_jsonb(c)
    $sql$,
    case when v_colunas is null then '' else v_colunas || ',' end,
    coalesce(v_condicao, '')
  )
  into v_linha
  using v_valores, p_metadata_set, v_remover, p_conversation_id, p_organization_id, coalesce(p_expect, '{}'::jsonb);

  return v_linha;
end;
$$;

revoke execute on function public.fn_conversation_patch(uuid, uuid, jsonb, jsonb, jsonb, jsonb)
  from public, anon;
-- `authenticated` mantém a chamada: a rota de "IA com o dono" escreve com o
-- client do REQUEST (é a policy `conversations_select` que aplica o
-- `visibility_mode`), e a função é `security invoker` — quem não pode atualizar
-- a linha continua sem poder.
grant execute on function public.fn_conversation_patch(uuid, uuid, jsonb, jsonb, jsonb, jsonb)
  to authenticated, service_role;

notify pgrst, 'reload schema';
