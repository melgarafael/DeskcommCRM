-- 9627 — (#5430) PAGAMENTO MANUAL CONFIRMADO PELO DONO DA INSTALAÇÃO
-- manifest: **Registrar pagamento manual (#5430).** O revendedor num país sem
-- Stripe/Asaas/Efi confirma à mão a transferência/Pix e ativa a assinatura até
-- o fim do período comprado. A linha de `cobranca_assinaturas` ganha a trilha
-- do pagamento — dia, valor, referência, quem confirmou e quando — para o
-- acesso pago à mão não ficar indistinguível de uma confirmação do provedor.
-- `proximo_vencimento` continua sendo o fim do período pago (a régua o usa), e
-- `periodo_pago_desde` (0679) já marca que houve dinheiro: sem provedor, é o
-- que separa a dívida de ATRASO da dívida de TESTE.
-- Nenhum valor novo de vocabulário e nenhuma função: o estado continua
-- `trial|ativa|em_atraso|cancelada`, e só a rota do dono (com a chave de
-- cobrança ligada) grava estas colunas.
--
-- Idempotente (`add column if not exists`, `drop constraint if exists` + `add`);
-- o add de constraint mora num bloco `do` porque o `update.sh` roda sem
-- `ON_ERROR_STOP`: um drop solto seguido de add que falhasse deixaria a coluna
-- sem guarda. As linhas que existem hoje têm tudo nulo, então os CHECKs passam.

alter table public.cobranca_assinaturas
  add column if not exists pagamento_manual_em date,
  add column if not exists pagamento_manual_valor_cents integer,
  add column if not exists pagamento_manual_referencia text,
  add column if not exists pagamento_manual_por uuid,
  add column if not exists pagamento_manual_confirmado_em timestamptz;

do $pagamento_manual$
begin
  -- Valor é dinheiro em centavos: zero ou negativo não é pagamento.
  alter table public.cobranca_assinaturas
    drop constraint if exists cobranca_assinaturas_pagamento_manual_valor_check;
  alter table public.cobranca_assinaturas
    add constraint cobranca_assinaturas_pagamento_manual_valor_check
    check (pagamento_manual_valor_cents is null or pagamento_manual_valor_cents >= 1);

  alter table public.cobranca_assinaturas
    drop constraint if exists cobranca_assinaturas_pagamento_manual_referencia_check;
  alter table public.cobranca_assinaturas
    add constraint cobranca_assinaturas_pagamento_manual_referencia_check
    check (pagamento_manual_referencia is null or char_length(pagamento_manual_referencia) between 1 and 200);

  -- Trilha completa ou nenhuma: um pagamento "confirmado" sem quem confirmou,
  -- sem dia ou sem valor não é trilha — e não pode existir pela metade.
  alter table public.cobranca_assinaturas
    drop constraint if exists cobranca_assinaturas_pagamento_manual_trilha_check;
  alter table public.cobranca_assinaturas
    add constraint cobranca_assinaturas_pagamento_manual_trilha_check
    check (
      (pagamento_manual_confirmado_em is null
        and pagamento_manual_em is null
        and pagamento_manual_valor_cents is null
        and pagamento_manual_por is null)
      or
      (pagamento_manual_confirmado_em is not null
        and pagamento_manual_em is not null
        and pagamento_manual_valor_cents is not null
        and pagamento_manual_por is not null)
    );
end
$pagamento_manual$;
