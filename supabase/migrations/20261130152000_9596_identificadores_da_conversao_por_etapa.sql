-- #5391 — QUAIS identificadores do contato cada etapa manda (#5391, fatia 3).
-- manifest: coluna `identificadores` (jsonb) nas regras de conversão da Meta e
-- do Google, com CHECK do vocabulário e default que preserva o payload de hoje.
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
