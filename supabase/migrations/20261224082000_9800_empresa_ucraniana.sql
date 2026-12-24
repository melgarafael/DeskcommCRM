-- manifest: **Ucrânia: ЄДРПОУ/РНОКПП em `companies`.** `companies_normalized_cnpj_digits` passa a aceitar também 8 dígitos (ЄДРПОУ) e 10 (РНОКПП). O dígito de controle é conferido no código, pelo país da organização; o tipo de empresa usa a coluna `legal_nature`, que já existia. Só alarga o CHECK. Idempotente; espelho no `baseline.sql`.

-- 9800 — a empresa ucraniana cabe em `companies`.

alter table public.companies
  drop constraint if exists companies_normalized_cnpj_digits;

alter table public.companies
  add constraint companies_normalized_cnpj_digits
  check (normalized_cnpj is null or normalized_cnpj ~ '^([0-9A-Z]{14}|[0-9]{8}|[0-9]{10})$');
