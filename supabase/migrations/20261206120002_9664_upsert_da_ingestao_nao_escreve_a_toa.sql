-- manifest: o upsert da ingestão deixa de escrever a linha quando o payload não muda nada — `fn_upsert_wa_conversation` lê antes de inserir e `fn_upsert_wa_contact` só atualiza o que mudou. É o que tira duas posições de fila por mensagem da rajada que estourava o `lock_timeout` (`55P03`, issue #5219).
--
-- ─── O defeito medido (issue #5219) ────────────────────────────────────────
--
-- Num minuto de uso normal do Inbox: 8 × `55P03`, 1 × `57014`, 1 × `40P01`, com
-- cinco processos esperando a MESMA tupla de `contacts` por 1,0–1,6 s e dois
-- esperando a MESMA tupla de `conversations` por até 3,4 s.
--
-- Medido em Postgres 17, duas sessões, com `lock_timeout = 300ms` (o do papel
-- `authenticator`, migration 0243) e as funções anteriores a esta migration:
--
--     B> ERROR: canceling statement due to lock timeout
--     B> CONTEXT: while locking tuple (0,1) in relation "conversations"
--     B> SQL statement "insert into public.conversations … do update set updated_at = now()"
--
-- A sessão A apenas segurava a linha (`select … for update`) — como a
-- transação da mensagem anterior da rajada. A sessão B não tinha NADA para
-- escrever: a conversa já existia com o mesmo `channel`/`status`/`metadata`, e
-- a ficha do contato já tinha o mesmo `display_name`, o mesmo `notify_name` e
-- o mesmo telefone. As duas escritas existiam só para carimbar `updated_at`.
--
-- ─── O que muda ────────────────────────────────────────────────────────────
--
--   1. `fn_upsert_wa_conversation`: LEITURA primeiro. A conversa 1:1 do par
--      (organização, contato, sessão) é o caso de esmagadora maioria das
--      mensagens; quando ela existe, a função devolve o id sem tocar na linha.
--      `insert … on conflict do update set updated_at = now()` sai: ele
--      reescrevia a MESMA linha a cada mensagem, com versão nova (bloat) e
--      trava exclusiva de tupla (fila). O `unique` parcial
--      `uniq_conversations_1to1_per_contact_session` continua sendo a rede de
--      segurança da corrida de criação: o ramo de INSERT mantém o MESMO alvo de
--      conflito (`do nothing`) e relê a linha que ele apontou.
--   2. `fn_upsert_wa_contact`: o UPDATE do ramo "já existe" ganha a GUARDA de
--      conteúdo no `where`. Se o payload não muda telefone, `phone_whatsapp`,
--      nome, `waha_lid`, `waha_chat_id`, `notify_name` nem o registro de
--      conflito de telefone, o UPDATE casa ZERO linhas — e o Postgres não pega
--      trava nenhuma. Assim as duas funções deixam de reescrever a ficha e a
--      conversa quando o aviso não traz nada novo.
--
-- ⚠️ O corpo das duas funções é o VIGENTE na `main` (última definição do
-- `baseline.sql`), copiado inteiro: esta migration só corta a escrita que não
-- tem o que escrever. Multi-telefone (`contact_phones`, Spec 31/B1),
-- `phone_whatsapp`, `contact.phone_added` na transição (#3315) e a tag de
-- contato novo (9611) continuam exatamente como estavam — reescrever a função
-- "de memória", a partir de uma versão antiga, os apagaria em silêncio.
--
-- ─── O que NÃO muda, e é de propósito ───────────────────────────────────────
--
-- O `fn_service_lock(org, contato)` (advisory por contato) e o
-- `lock_timeout` de 4 s do papel `authenticator` ficam como estão: a fila por
-- contato é o mutex do atendimento, e prazo de trava é decisão do mantenedor. O
-- que esta migration faz é parar de entrar nessa fila sem ter o que escrever.
--
-- O ramo do telefone EXTRA (mensagem chegando por um número secundário da
-- ficha) continua tocando `contact_phones` e a ficha: ele não é o caminho da
-- rajada do relato (o mesmo chat chega sempre pelo principal), e mexer nele
-- alargaria o risco sem medição.
--
-- ─── Prova ─────────────────────────────────────────────────────────────────
--
-- `tests/unit/rajada-de-mensagens-nao-trava-a-linha.test.ts` (a reentrega da
-- rajada não abre transação que trava a linha, e o SQL acima é o que sobra no
-- caminho da mensagem NOVA). Medição de duas sessões no corpo do PR #5219.
-- Reaplicável: `create or replace` nas duas funções, `revoke`/`grant`
-- repetidos com a ACL da última definição.

create or replace function public.fn_upsert_wa_conversation(
  p_org uuid, p_contact uuid, p_session uuid
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  -- Leitura primeiro, e sem trava: a conversa do par já existe em quase toda
  -- mensagem, e é por isso que o `do update` custava uma posição de fila por
  -- entrega sem gravar informação nenhuma.
  select id into v_id from public.conversations
   where organization_id = p_org and contact_id = p_contact
     and channel_session_id = p_session and is_group = false;
  if v_id is not null then return v_id; end if;

  -- Corrida de criação: `do nothing` mantém o MESMO alvo de conflito do
  -- `on conflict` antigo (o unique parcial 1:1), e a releitura devolve a linha
  -- que a outra transação gravou. Não captura `unique_violation` alheia.
  insert into public.conversations (organization_id, contact_id, channel_session_id, channel, status, is_group, unread_count_for_assignee, metadata)
  values (p_org, p_contact, p_session, 'whatsapp', 'open', false, 0, '{}'::jsonb)
  on conflict (organization_id, contact_id, channel_session_id) where is_group = false
  do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.conversations
     where organization_id = p_org and contact_id = p_contact
       and channel_session_id = p_session and is_group = false;
  end if;
  return v_id;
end; $$;

revoke all on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) from public;
revoke execute on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) from anon, authenticated;
grant execute on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) to service_role;

create or replace function public.fn_upsert_wa_contact(
  p_org uuid, p_kind text, p_phone text, p_lid text, p_chat_id text, p_notify text
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_extra uuid;
  v_conflito text;
  v_lid text := nullif(regexp_replace(coalesce(p_lid, ''), '@.*$', ''), '');
  v_phone text := nullif(p_phone, '');
  v_canon text;
  v_digits text;
  v_alt text;
  v_telefone_antes text;
  v_tag text;
begin
  -- Celular BR de 12 dígitos (local 6–9) ganha o nono. A grafia sem o 9 fica
  -- em v_alt só para a BUSCA — não se escreve mais.
  if v_phone is not null then
    v_digits := regexp_replace(v_phone, '\D', '', 'g');
    if v_digits ~ '^55[1-9][0-9][6-9][0-9]{7}$' then
      v_alt := '+' || v_digits;
      v_phone := '+55' || substring(v_digits from 3 for 2) || '9' || substring(v_digits from 5);
    elsif v_digits ~ '^55[1-9][0-9]9[6-9][0-9]{7}$' then
      v_phone := '+' || v_digits;
      v_alt := '+55' || substring(v_digits from 3 for 2) || substring(v_digits from 6);
    end if;
    v_canon := public.fn_telefone_canonico(v_phone);
  end if;

  if v_lid is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and wa_lid = v_lid and is_merged_into is null
     limit 1;
    if v_id is null then
      select t.contact_id, t.id into v_id, v_extra
        from public.contact_phones t
        join public.contacts c on c.id = t.contact_id and c.organization_id = t.organization_id
       where t.organization_id = p_org and t.wa_lid = v_lid and c.is_merged_into is null
       limit 1;
    end if;
  end if;

  if v_id is null and v_phone is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and is_merged_into is null
       and phone_number in (v_phone, v_alt)
     order by case when phone_number = v_phone then 0 else 1 end
     limit 1;
  end if;

  if v_id is null and v_canon is not null then
    select t.contact_id, t.id into v_id, v_extra
      from public.contact_phones t
      join public.contacts c on c.id = t.contact_id and c.organization_id = t.organization_id
     where t.organization_id = p_org and t.phone_number = v_canon and c.is_merged_into is null
     limit 1;
  end if;

  -- Achada pelo `lid` do principal, com um número que já é extra DESTA ficha:
  -- é o extra falando, não um principal novo.
  if v_id is not null and v_extra is null and v_canon is not null then
    select t.id into v_extra from public.contact_phones t
     where t.organization_id = p_org and t.contact_id = v_id and t.phone_number = v_canon;
  end if;

  if v_extra is not null then
    -- O `lid` de quem escreveu fica com o extra, se ainda não é de ninguém.
    update public.contact_phones t set
      wa_lid = case
        when t.wa_lid is null and v_lid is not null
         and not exists (select 1 from public.contacts c
                          where c.organization_id = p_org and c.is_merged_into is null and c.wa_lid = v_lid)
         and not exists (select 1 from public.contact_phones o
                          where o.organization_id = p_org and o.wa_lid = v_lid)
        then v_lid else t.wa_lid end,
      whatsapp = case when v_canon is not null and t.phone_number = v_canon then 'sim' else t.whatsapp end
     where t.id = v_extra and t.organization_id = p_org;

    update public.contacts set
      display_name = coalesce(display_name, nullif(p_notify, '')),
      updated_at = now()
    where id = v_id and organization_id = p_org;
    return v_id;
  end if;

  if v_id is not null and v_phone is not null and (
    exists (
      select 1 from public.contacts
       where organization_id = p_org and phone_number = v_phone
         and is_merged_into is null and id <> v_id
    ) or exists (
      select 1 from public.contact_phones t
       where t.organization_id = p_org and t.phone_number = v_canon and t.contact_id <> v_id
    )
  ) then
    v_conflito := v_phone;
    v_phone := null;
  end if;

  if v_id is not null then
    -- (#3315) O estado ANTES da gravação decide se houve TRANSIÇÃO de vazio
    -- para preenchido. `phone_number = v_alt` não é transição — é a promoção da
    -- grafia de 12 para a canônica de 13, do MESMO número que já estava na
    -- ficha, e não "um contato ganhou telefone".
    --
    -- A primeira leitura vai SEM `for update`: travar aqui reintroduziria, em
    -- toda mensagem, exatamente a fila que esta migration tira (issue #5219).
    -- Ficha que já tem telefone não volta a ficar vazia por esta função, então
    -- a leitura sem trava basta para decidir que NÃO há transição.
    select phone_number into v_telefone_antes
      from public.contacts where id = v_id;

    -- (#3315) Só quando PODE haver transição — o payload traz telefone e a
    -- ficha parece vazia — a leitura se repete com a linha travada. Sem isso,
    -- dois escritores na mesma ficha vazia (a agenda do celular, o histórico,
    -- Meta ou Zernio, ou um chat `@lid` e um `@c.us` da mesma pessoa, que não
    -- dividem a fila da conversa) liam os dois "vazio": o primeiro gravava e
    -- emitia, e o UPDATE do segundo, reavaliado na versão nova, passava pela
    -- guarda com outro `notify_name`/`waha_chat_id`/`waha_lid` e emitia de
    -- novo. Esta releitura espera o primeiro terminar e enxerga o telefone já
    -- gravado. Não é o caminho da rajada: acontece uma vez por ficha.
    if v_phone is not null and v_telefone_antes is null then
      select phone_number into v_telefone_antes
        from public.contacts where id = v_id for update;
    end if;

    update public.contacts set
      -- Promove 12→13 quando é a MESMA pessoa e o canônico está livre.
      -- Outro número (pessoa diferente) continua intocável.
      phone_number = case
        when v_phone is not null and (phone_number is null or phone_number = v_alt) then v_phone
        else phone_number
      end,
      phone_whatsapp = case
        when v_phone is not null and (phone_number is null or phone_number in (v_phone, v_alt)) then 'sim'
        else phone_whatsapp
      end,
      display_name = coalesce(display_name, nullif(p_notify, '')),
      source_metadata = source_metadata
        || case when v_lid is not null then jsonb_build_object('waha_lid', v_lid) else '{}'::jsonb end
        || case when p_chat_id is not null then jsonb_build_object('waha_chat_id', p_chat_id) else '{}'::jsonb end
        || case when nullif(p_notify, '') is not null then jsonb_build_object('notify_name', p_notify) else '{}'::jsonb end
        || case when v_conflito is not null then jsonb_build_object('telefone_em_conflito', v_conflito) else '{}'::jsonb end,
      updated_at = now()
    -- A GUARDA DO WHERE é o conserto: sem ela, todo webhook reescrevia a ficha
    -- (versão nova + trava exclusiva de tupla) só para carimbar `updated_at`.
    -- As condições repetem, uma a uma, o que o `set` mudaria — se nenhuma for
    -- verdadeira, o UPDATE casa ZERO linhas e não pega trava nenhuma.
    where id = v_id
      and (
           (v_phone is not null and (phone_number is null or phone_number = v_alt))
        or (v_phone is not null and phone_number in (v_phone, v_alt) and phone_whatsapp is distinct from 'sim')
        or (display_name is null and nullif(p_notify, '') is not null)
        or (v_lid is not null and coalesce(source_metadata->>'waha_lid', '') <> v_lid)
        or (p_chat_id is not null and coalesce(source_metadata->>'waha_chat_id', '') <> p_chat_id)
        or (nullif(p_notify, '') is not null and coalesce(source_metadata->>'notify_name', '') <> p_notify)
        or (v_conflito is not null and coalesce(source_metadata->>'telefone_em_conflito', '') <> v_conflito)
      );

    -- (#3315) `contact.phone_added` sai da MESMA transação da gravação, e só
    -- quando ELA preencheu a ficha que estava vazia — a regra que este gatilho
    -- dispara lê o contato para decidir, e a guarda `no_phone` mata com
    -- `no_phone` quem chega sem número. Emitir antes da gravação entregaria à
    -- regra um contato ainda vazio — e o defeito é MUDO.
    --
    -- `found` confirma a transição: com a guarda, a gravação pode casar zero
    -- linhas, e aí não houve ganho nenhum de telefone.
    --
    -- Sem disparo em dobro: emitiu aqui, o `update` de `lib/channels/zernio/ingest.ts`
    -- (que exige `phone_number is null`) já não casa linha nenhuma e não emite.
    if found and v_phone is not null and v_telefone_antes is null then
      perform public.emit_event(
        'contact.phone_added', 'contact', v_id,
        jsonb_build_object('phone_number', v_phone), '{}'::jsonb, p_org);
    end if;

    return v_id;
  end if;

  -- (9611) A tag de contato novo da organização (doc 436, opção B): só a ficha
  -- que NASCE aqui a recebe, e só se a organização ligou a opção. Desligada
  -- (chave ausente, vazia ou que não é texto) a ficha nasce sem tag, como
  -- sempre. Mesma régua de `normalizarTag` (lib/contacts/tag-normalizada.ts):
  -- aparada, minúscula, até 40.
  select case when jsonb_typeof(o.settings #> '{crm,tag_de_contato_novo}') = 'string'
           then nullif(left(lower(btrim(o.settings #>> '{crm,tag_de_contato_novo}')), 40), '')
         end
    into v_tag
    from public.organizations o where o.id = p_org;

  begin
    insert into public.contacts (organization_id, phone_number, phone_whatsapp, source, consent, tags, source_metadata, display_name)
    values (p_org, v_phone, case when v_phone is not null then 'sim' end, 'whatsapp', '{}'::jsonb,
      case when v_tag is null then '{}'::text[] else array[v_tag] end,
      case when v_lid is not null
        then jsonb_build_object('waha_lid', v_lid, 'waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, ''))
        else jsonb_build_object('waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, '')) end,
      nullif(p_notify, ''))
    returning id into v_id;
    return v_id;
  exception when unique_violation then
    -- A corrida perdida: quem ganhou pode ter gravado o número como principal
    -- OU como extra (a regra "um número, uma ficha" também levanta 23505).
    select id into v_id from public.contacts
     where organization_id = p_org and is_merged_into is null
       and (
         (v_phone is not null and phone_number = v_phone)
         or (v_alt is not null and phone_number = v_alt)
         or (v_lid is not null and wa_lid = v_lid)
       )
     order by case when phone_number = v_phone then 0 else 1 end
     limit 1;
    if v_id is null then
      select t.contact_id into v_id
        from public.contact_phones t
        join public.contacts c on c.id = t.contact_id and c.organization_id = t.organization_id
       where t.organization_id = p_org and c.is_merged_into is null
         and ((v_canon is not null and t.phone_number = v_canon)
              or (v_lid is not null and t.wa_lid = v_lid))
       limit 1;
    end if;
    return v_id;
  end;
end; $$;

revoke all on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) from public;
revoke execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) from anon, authenticated;
grant execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) to service_role;

notify pgrst, 'reload schema';
