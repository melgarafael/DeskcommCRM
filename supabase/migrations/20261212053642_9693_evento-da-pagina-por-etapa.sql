-- manifest: evento da etapa da Meta para quem veio pela página do anúncio (`meta_ads_conversion_rules.meta_event_da_pagina`, CHECK próprio aceitando `null` ou `Lead`, mantendo `meta_event` intocado, e atualização de `fn_marcar_configuracao_regra_meta` para renovar `configured_at` na troca do campo novo, #5190).
--
-- ─── O que muda ──────────────────────────────────────────────────────────────
-- Cada regra de etapa da Meta (`meta_ads_conversion_rules`) ganha a coluna
-- opcional `meta_event_da_pagina`, sem default. Quando preenchida (hoje só
-- `'Lead'`), define o evento enviado à Meta para quem veio pela página do
-- anúncio (`system_generated`), mantendo `meta_event` para quem veio pelo
-- clique-para-WhatsApp (`business_messaging`).
--
-- ─── Por que um CHECK separado de `meta_event` ───────────────────────────────
-- `meta_ads_conversion_rules_evento_conhecido` (o CHECK de `meta_event`) fica
-- intocado, e é ELE que recusa `'Lead'` no evento PRINCIPAL da regra, o que vale
-- para quem veio pelo clique-para-WhatsApp. Acrescentar `'Lead'` àquela lista
-- abriria essa porta. Por isso a coluna nova tem o CHECK dela
-- (`meta_ads_conversion_rules_evento_da_pagina_conhecido`), que só admite `null`
-- ou `'Lead'` NELA e não decide nada sobre `meta_event`.
--
-- ─── O que cada camada garante ───────────────────────────────────────────────
-- No banco, o CHECK principal garante que `'Lead'` nunca é gravado no evento
-- principal, e o CHECK novo garante que a coluna nova só guarda `null` ou
-- `'Lead'`. Nenhum dos dois garante que o clique-para-WhatsApp nunca receba
-- `Lead`: isso depende de duas proteções da aplicação — a seleção pela origem do
-- contato (`eventoMetaParaOrigem`, usada pelo `envio.handler.ts`) e a trava do
-- transporte (`lib/plataformas-de-anuncio/meta/conversions.ts`), que recusa
-- `Lead` quando o envio carrega o clique do anúncio (`business_messaging`).
--
-- ─── Por que um único bloco `do $...$` ───────────────────────────────────────
-- O `update.sh` do kit self-host aplica o baseline sem `ON_ERROR_STOP`. Um
-- `drop constraint` seguido de `add constraint` soltos poderia deixar a tabela
-- sem a guarda em caso de falha intermediária. Num único bloco `do`, ou tudo
-- aplica ou nada muda.

do $eventoPagina9693$ begin
  alter table public.meta_ads_conversion_rules
    add column if not exists meta_event_da_pagina text;

  update public.meta_ads_conversion_rules
     set meta_event_da_pagina = null
   where meta_event_da_pagina is not null
     and meta_event_da_pagina not in ('Lead');

  alter table public.meta_ads_conversion_rules
    drop constraint if exists meta_ads_conversion_rules_evento_da_pagina_conhecido;
  alter table public.meta_ads_conversion_rules
    add constraint meta_ads_conversion_rules_evento_da_pagina_conhecido
    check (meta_event_da_pagina is null or meta_event_da_pagina in ('Lead'));

  comment on column public.meta_ads_conversion_rules.meta_event_da_pagina is
    'Evento padrão da Meta enviado nesta etapa somente para quem veio pela página do anúncio (#5190). Nulo mantém o evento de meta_event. O CHECK desta coluna (meta_ads_conversion_rules_evento_da_pagina_conhecido) só admite nulo ou Lead aqui. Quem impede Lead no evento principal é o CHECK de meta_event (meta_ads_conversion_rules_evento_conhecido), que esta coluna não altera. Que o clique-para-WhatsApp não receba Lead depende de duas proteções da aplicação: a seleção pela origem do contato e a trava do transporte.';
end $eventoPagina9693$;

create or replace function public.fn_marcar_configuracao_regra_meta()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.configured_at := coalesce(new.configured_at, now());
  elsif new.stage_id is distinct from old.stage_id
     or new.meta_event is distinct from old.meta_event
     or new.meta_event_da_pagina is distinct from old.meta_event_da_pagina
     or (new.enabled and not old.enabled) then
    new.configured_at := now();
  else
    new.configured_at := old.configured_at;
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_marcar_configuracao_regra_meta() from public, anon, authenticated;
grant execute on function public.fn_marcar_configuracao_regra_meta() to service_role;
