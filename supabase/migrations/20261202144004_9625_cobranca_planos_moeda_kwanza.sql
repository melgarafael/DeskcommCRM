-- manifest: O plano de cobrança do revendedor aceita Kwanza (AOA), a moeda de Angola (#5429). O CHECK de `cobranca_planos.moeda` (nomeado na 9332) passa de `BRL`, `USD` e `EUR` para incluir `AOA`; nenhuma moeda que já valia sai. O preço é cadastrado e exibido em kwanza (`lib/money.ts` já serve AOA desde a moeda da organização), e o MEIO de pagamento angolano — Multicaixa Express, Referência Multicaixa, transferência — ainda não tem adaptador em `lib/cobranca/provedores/`, então fica declarado na issue, não inventado aqui. Aditiva: só troca o CHECK por um mais largo; toda linha existente (BRL, USD ou EUR) já cumpre o novo.
-- ============================================================================
-- 9625 — PLANO EM KWANZA (AOA) NA COBRANÇA DO REVENDEDOR (#5429).
--
-- Renumerada de 9594 e de 9600: o 9594 já pertence ao PR #5265 (aberto antes), e o
-- 9600 ficou abaixo da última migration da main e colidia com o #5514.
--
-- A coluna `moeda` nasceu na 0583 com CHECK só `BRL`, e a 9332 a abriu para
-- `USD` e `EUR`. Quem revende o DeskcommCRM em Angola anuncia o preço em
-- kwanza e não conseguia cadastrar o plano: o CHECK recusava `AOA` na criação,
-- antes de qualquer provedor entrar na conversa.
--
-- ─── O formato: AOA tem duas unidades menores, como BRL e USD ───────────────
--
-- Medido antes de escrever, e não presumido: o ISO 4217 e o CLDR dão a AOA
-- duas casas (o cêntimo), então `preco_cents` continua sendo ×100 como nas
-- outras três moedas — nada de régua especial no schema nem no parser
-- (`parseReaisToCents` multiplica por 100 para toda moeda; quem deriva as
-- casas é `casasDaMoeda` em `lib/money.ts`, a partir do próprio `Intl`).
-- A tela escreve `150 000,00 Kz` (símbolo Kz depois do número, vírgula
-- decimal e espaço de milhar é a convenção de `pt-AO` que o ICU resolve) —
-- comportamento que `lib/money.test.ts` já prende para a moeda da organização.
--
-- ─── O que NÃO entra aqui ──────────────────────────────────────────────────
--
-- Provedor de pagamento angolano. `PROVEDORES_DE_COBRANCA` segue
-- `stripe`/`asaas`/`efi`, e nem a Stripe nem os dois brasileiros cobram AOA:
-- com um plano em kwanza o checkout não tem adaptador. O encaixe
-- (`lib/cobranca/provedores/contrato.ts`, ADR-0004) é a entrega seguinte da
-- issue #5429 (saída 3, com Multicaixa Express/Referência), e o adaptador de
-- lá é quem vai declarar as moedas que aceita — a mesma régua de
-- `MOEDAS_DO_ASAAS`/`MOEDAS_DO_EFI`. Não se inventa integração de pagamento
-- numa migration de vocabulário.
--
-- ─── Por que o CHECK é recriado num bloco só ───────────────────────────────
--
-- Mesmo desenho da 9332: `update.sh` aplica o baseline sem `ON_ERROR_STOP` e
-- em autocommit, e um `add` que falhasse depois de um `drop` solto deixaria a
-- coluna sem CHECK nenhum. Derrubar e recriar o mesmo nome dentro de um `do`
-- mantém a janela fechada, e as linhas que existem cumprem o vocabulário novo.
--
-- No `baseline.sql` este vocabulário NÃO ganha bloco próprio: a constraint
-- aparece UMA vez, no bloco único da 9332, EDITADO no lugar — é a regra de
-- `tests/unit/baseline-constraint-reconstruida.test.ts` (reconstruir a mesma
-- constraint em série faz o reaplicar falhar em banco com dados do vocabulário
-- mais novo e deixa a tabela sem CHECK entre o drop e o add).
-- ============================================================================

do $moeda_do_plano_aoa$
begin
  alter table public.cobranca_planos
    drop constraint if exists cobranca_planos_moeda_check;
  alter table public.cobranca_planos
    add constraint cobranca_planos_moeda_check
    check (moeda = any (array['BRL'::text, 'USD'::text, 'EUR'::text, 'AOA'::text]));
end
$moeda_do_plano_aoa$;
