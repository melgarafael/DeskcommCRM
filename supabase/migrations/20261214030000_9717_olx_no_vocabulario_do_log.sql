-- manifest: o `olx` volta ao vocabulário de `webhook_events_log.provider` na CADEIA. A 9422 (canal da OLX) reconstruiu a constraint com `olx`; a 9714 (Loja Integrada) reconstruiu a MESMA constraint com a lista que ela enxergava e sem `olx` — então quem aplica a cadeia em ordem deixa de aceitar `olx` em silêncio (23514 na primeira gravação) enquanto o baseline, que tem o valor no bloco único, continua aceitando. A cerca `check-do-baseline-nao-diverge-da-cadeia` pegou a divergência: `olx` só no baseline, ausente na última definição da cadeia.
--
-- ─── Por que uma migration nova, e não a 9714 editada ──────────────────────
--
-- A 9714 já está na main e já foi aplicada em instalação real. Editar
-- migration aplicada é proibido pela doutrina do repo
-- (`tests/unit/migrations-nao-encolhem-vocabulario.test.ts`): quem instalou pela
-- cadeia ficaria com arquivo diferente do aplicado. Então a lista INTEIRA — a
-- de hoje na main mais o `olx` — sai aqui, forward-fix, no mesmo molde da 9531
-- (que fez isso para `channel_sessions` e `conversations` depois da 9471).
--
-- ─── Numeração ─────────────────────────────────────────────────────────────
--
-- 9716 já está tomado por PRs abertos desta frente; 9717 é o próximo livre. O
-- carimbo ordena depois de qualquer 9716 candidata, para o valor da OLX não
-- depender de quem mergulha primeiro.
--
-- ─── Reaplicação ───────────────────────────────────────────────────────────
--
-- Um bloco `do` com drop + add juntos: o `update.sh` roda sem `ON_ERROR_STOP` e
-- um drop solto deixaria a tabela sem guarda entre os dois comandos. Alargamento
-- puro não exige backfill: aceitar MAIS valores não invalida linha que já
-- passava. Idempotente.

do $migration_9717$
begin
  alter table public.webhook_events_log
    drop constraint if exists webhook_events_log_provider_check;
  alter table public.webhook_events_log
    add constraint webhook_events_log_provider_check check (provider in (
      'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy',
      'stripe', 'asaas', 'efi', 'telegram', 'olx', 'loja_integrada'
    ));
end
$migration_9717$;
