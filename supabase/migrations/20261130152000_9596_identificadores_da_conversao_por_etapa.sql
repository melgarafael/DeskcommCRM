-- #5391 — QUAIS identificadores do contato cada etapa manda (#5391, fatia 3).
-- manifest: colunas `identificadores` e `identificadores_exigidos` (jsonb) nas
-- regras de conversão da Meta e do Google, com CHECK do vocabulário, CHECK de
-- que o exigido é subconjunto do enviado, e defaults que preservam o payload de
-- hoje.
--
-- A coluna guarda o pedido da regra, não o payload: o transporte continua
-- montando `user_data` (Meta) e `userIdentifiers` (Google) e é quem decide
-- hash, consentimento e ausência de dado. O vocabulário dos valores mora em
-- `lib/conversoes/identificadores-da-conversao.ts`; o CHECK aqui é a segunda
-- linha de defesa, para um UPDATE manual ou uma versão futura não gravar nome
-- que o transporte não conhece (que sairia sem erro e sem efeito).
--
-- Padrões que preservam o comportamento de hoje:
--   * Meta: `["ph"]` — o telefone em hash que já sai. Todo dado novo começa
--     desligado.
--   * Google: `[]` — quem liga o telefone lá é `google_send_hashed_phone` na
--     conexão; a regra nova não muda aquele caminho.

alter table public.meta_ads_conversion_rules
  add column if not exists identificadores jsonb not null default '["ph"]'::jsonb;

alter table public.meta_ads_conversion_rules
  drop constraint if exists meta_ads_conversion_rules_identificadores_conhecidos;
alter table public.meta_ads_conversion_rules
  add constraint meta_ads_conversion_rules_identificadores_conhecidos
  check (
    jsonb_typeof(identificadores) = 'array'
    and identificadores <@
      '["ph","em","fn","ln","db","ct","st","zp","country","external_id","client_ip_address","client_user_agent","fbc","fbp"]'::jsonb
  );

comment on column public.meta_ads_conversion_rules.identificadores is
  'Identificadores do contato que esta etapa pede à Meta (#5391). Vocabulário em lib/conversoes/identificadores-da-conversao.ts. Default ["ph"] = o payload que já existia; dado novo nasce desligado.';

alter table public.google_ads_conversion_rules
  add column if not exists identificadores jsonb not null default '[]'::jsonb;

alter table public.google_ads_conversion_rules
  drop constraint if exists google_ads_conversion_rules_identificadores_conhecidos;
alter table public.google_ads_conversion_rules
  add constraint google_ads_conversion_rules_identificadores_conhecidos
  check (
    jsonb_typeof(identificadores) = 'array'
    and identificadores <@
      '["ph","em","fn","ln","ct","st","zp","country","external_id","client_ip_address","client_user_agent"]'::jsonb
  );

comment on column public.google_ads_conversion_rules.identificadores is
  'Identificadores do contato que esta etapa pede ao Google Ads (#5391). Default [] = nada muda; o telefone continua dependendo de google_send_hashed_phone.';

-- ─── O MÍNIMO PARA O EVENTO SAIR (#5391) ────────────────────────────────────
--
-- A issue pede DUAS escolhas por etapa: QUAIS identificadores vão e qual é o
-- MÍNIMO para o evento sair. Sem a segunda, o evento sai só com o telefone, a
-- plataforma não casa e o livro-razão o registra como enviado — sucesso falso.
--
-- `[]` (o default) = sem mínimo = exatamente o comportamento de hoje.
--
-- O CHECK de subconjunto não é redundância do da aplicação: ele impede a regra
-- IMPOSSÍVEL (exigir `em` numa etapa que não manda `em`), que só falharia
-- depois, no envio, como um evento que nunca sai. `<@` sobre arrays jsonb é a
-- contenção de conjuntos do próprio Postgres.

alter table public.meta_ads_conversion_rules
  add column if not exists identificadores_exigidos jsonb not null default '[]'::jsonb;

alter table public.meta_ads_conversion_rules
  drop constraint if exists meta_ads_conversion_rules_identificadores_exigidos_conhecidos;
alter table public.meta_ads_conversion_rules
  add constraint meta_ads_conversion_rules_identificadores_exigidos_conhecidos
  check (
    jsonb_typeof(identificadores_exigidos) = 'array'
    and identificadores_exigidos <@
      '["ph","em","fn","ln","db","ct","st","zp","country","external_id","client_ip_address","client_user_agent","fbc","fbp"]'::jsonb
  );

alter table public.meta_ads_conversion_rules
  drop constraint if exists meta_ads_conversion_rules_identificadores_exigidos_subconjunto;
alter table public.meta_ads_conversion_rules
  add constraint meta_ads_conversion_rules_identificadores_exigidos_subconjunto
  check (identificadores_exigidos <@ identificadores);

comment on column public.meta_ads_conversion_rules.identificadores_exigidos is
  'Mínimo para o evento desta etapa sair (#5391): subconjunto de `identificadores`. Default [] = sem mínimo, o comportamento anterior.';

alter table public.google_ads_conversion_rules
  add column if not exists identificadores_exigidos jsonb not null default '[]'::jsonb;

alter table public.google_ads_conversion_rules
  drop constraint if exists google_ads_conversion_rules_identificadores_exigidos_conhecidos;
alter table public.google_ads_conversion_rules
  add constraint google_ads_conversion_rules_identificadores_exigidos_conhecidos
  check (
    jsonb_typeof(identificadores_exigidos) = 'array'
    and identificadores_exigidos <@
      '["ph","em","fn","ln","ct","st","zp","country","external_id","client_ip_address","client_user_agent"]'::jsonb
  );

alter table public.google_ads_conversion_rules
  drop constraint if exists google_ads_conversion_rules_identificadores_exigidos_subconjunto;
alter table public.google_ads_conversion_rules
  add constraint google_ads_conversion_rules_identificadores_exigidos_subconjunto
  check (identificadores_exigidos <@ identificadores);

comment on column public.google_ads_conversion_rules.identificadores_exigidos is
  'Mínimo para o evento desta etapa sair (#5391): subconjunto de `identificadores`. Default [] = sem mínimo, o comportamento anterior.';
