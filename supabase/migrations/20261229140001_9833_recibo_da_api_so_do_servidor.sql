-- manifest: **O recibo da API é do servidor.** `idempotency_keys` só tem privilégio para `service_role`: quem grava, lê e apaga o recibo da `Idempotency-Key` é a rota, com a organização no filtro. As policies ficam.
--
-- No `baseline.sql` a revogação mora ao lado do grant da tabela, e não no fim do apêndice: o
-- `update.sh` reaplica o arquivo inteiro, e ali as duas linhas correm juntas.
revoke all on table public.idempotency_keys from public, anon, authenticated;
grant select, insert, update, delete on table public.idempotency_keys to service_role;

notify pgrst, 'reload schema';
