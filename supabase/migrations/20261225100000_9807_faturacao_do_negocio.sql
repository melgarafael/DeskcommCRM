-- manifest: Add billing_to, billing_company_name, billing_tax_id, billing_address and billing_address_same_as_delivery to crm_leads so a deal can be invoiced to a company (firm, NIF/NIPC, fiscal address) separate from the contact and from the delivery address (#6420, slice 1).

-- A FATURAÇÃO DO NEGÓCIO (#6420, fatia 1).
--
-- A pessoa compra em nome da empresa: a fatura sai com a firma, o NIF/NIPC e a
-- morada fiscal da empresa, e a entrega vai para a morada da pessoa. Até aqui
-- o negócio não tinha onde guardar isso (a saída era texto livre em
-- `custom_fields`). O módulo Empresas (`lib/crm-b2b`) é Brasil-only e pode
-- estar desligado, então os campos moram no próprio negócio.
--
-- `billing_to`: `contact` = o próprio contato (o comportamento de hoje; nulo
-- também significa isso) ou `company` = os dados abaixo. `billing_tax_id` é o
-- NIF/NIPC (validado pelo perfil do país em PT, ver `lib/leads/faturacao.ts`);
-- a coluna é texto, sem formato fixo, para não fechar a porta aos outros
-- países. `billing_address_same_as_delivery` começa `true` (a morada de
-- faturação é a de entrega até a pessoa desmarcar).
--
-- Nenhum dado existente muda: as colunas nascem nulas e o destino nulo é o
-- próprio contato. RLS não muda (as policies de `crm_leads` já cobrem a linha
-- inteira); os grants também não (as colunas são da tabela que o tenant já lê
-- e escreve).

alter table public.crm_leads
  add column if not exists billing_to text,
  add column if not exists billing_company_name text,
  add column if not exists billing_tax_id text,
  add column if not exists billing_address text,
  add column if not exists billing_address_same_as_delivery boolean not null default true;

do $faturacao_do_negocio$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'crm_leads_billing_to_check'
       and conrelid = 'public.crm_leads'::regclass
  ) then
    alter table public.crm_leads
      add constraint crm_leads_billing_to_check
      check (billing_to is null or billing_to in ('contact', 'company'));
  end if;
end
$faturacao_do_negocio$;

comment on column public.crm_leads.billing_to is
  'A quem a venda é faturada: contact (o próprio contato, padrão) ou company (os dados fiscais abaixo). Issue #6420.';
comment on column public.crm_leads.billing_company_name is
  'Firma (razão social) da empresa faturada. Issue #6420.';
comment on column public.crm_leads.billing_tax_id is
  'NIF/NIPC (ou documento fiscal do país) da empresa faturada. Issue #6420.';
comment on column public.crm_leads.billing_address is
  'Morada fiscal da empresa faturada, quando difere da morada de entrega. Issue #6420.';
comment on column public.crm_leads.billing_address_same_as_delivery is
  'true = a morada de faturação é a de entrega; false = a de billing_address. Issue #6420.';
