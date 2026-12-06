-- PAÍS PADRÃO DOS TELEFONES SEM DDI.
-- manifest: `organizations.default_phone_country` (ISO-2, default 'BR') e `webhook_sources.default_country` (ISO-2, nullable) — o país com que um número SEM DDI é lido na captação, no CSV e na API. Precedência: explícito → fonte → organização → BR. Espelho no baseline.
--
-- ─── POR QUÊ ───────────────────────────────────────────────────────────────
--
-- `normalizePhoneBR` lia todo número sem `+` como brasileiro: `0981123456`
-- (Paraguai) virava `+55 0981123456` e `595981123456` sem `+` virava null. A
-- leitura passou a receber o país (`normalizePhone(raw, pais)`), e o país
-- precisa vir de algum lugar quando não há combo na tela: formulário do site,
-- CSV, API, Lead Ads.
--
-- ─── POR QUE NÃO `organizations.country` ───────────────────────────────────
--
-- Aquele é o país LEGAL (documento, lei, perfil do LGPD). Uma organização
-- brasileira que vende no Paraguai tem `country = 'BR'` e telefone padrão 'PY',
-- e as duas coisas são verdade. Reaproveitar a coluna legal mudaria o CPF/CNPJ
-- de quem só quis mudar o DDI.
--
-- Coluna e não `settings` jsonb: é dado lido em toda captação, com valor
-- fechado, e jsonb sem schema central é anti-pattern 6.
--
-- ─── COMPATIBILIDADE ───────────────────────────────────────────────────────
--
-- A organização nasce em 'BR' e a fonte sem país (herda a da organização) — o
-- comportamento de antes. A exceção é a organização que JÁ declarou outro país
-- legal: ela começa com o telefone no mesmo país (só no instante em que a coluna
-- é criada; ver o bloco abaixo). Nenhum número já gravado muda.
--
-- Idempotente; o mesmo bloco está em `supabase/baseline.sql`.

-- A coluna nasce UMA vez, e é só nesse instante que o país legal é copiado: a organização que
-- já declarou um país diferente do Brasil (`country = 'PT'`) continua lendo número sem DDI no
-- país dela, como o schema do contato já fazia (só E.164 fora do Brasil). Reaplicar o baseline
-- num `update.sh` NÃO refaz a cópia — senão desfaria a escolha de quem mudou o padrão na tela.
do $f$ begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organizations' and column_name = 'default_phone_country'
  ) then
    alter table public.organizations add column default_phone_country text not null default 'BR';
    update public.organizations
       set default_phone_country = upper(country)
     where country ~ '^[A-Za-z]{2}$';
  end if;
end $f$;

alter table public.webhook_sources
  add column if not exists default_country text null;

do $f$ begin
  if not exists (select 1 from pg_constraint where conname = 'organizations_default_phone_country_check') then
    alter table public.organizations
      add constraint organizations_default_phone_country_check
      check (default_phone_country ~ '^[A-Z]{2}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'webhook_sources_default_country_check') then
    alter table public.webhook_sources
      add constraint webhook_sources_default_country_check
      check (default_country is null or default_country ~ '^[A-Z]{2}$');
  end if;
end $f$;

comment on column public.organizations.default_phone_country is
  'País (ISO-3166 alfa-2) com que um telefone SEM DDI é lido na captação, no CSV e na API. NÃO é o país legal (`country`).';
comment on column public.webhook_sources.default_country is
  'País (ISO-3166 alfa-2) dos telefones sem DDI desta fonte. Nulo = herda `organizations.default_phone_country`.';

notify pgrst, 'reload schema';
