-- 9803 — as contagens do Inbox não pagam compilação JIT
-- manifest: **As contagens do Inbox não pagam compilação JIT.** `fn_inbox_contagens` ganha `set jit = off`. O corpo chama campos calculados por conversa, o custo estimado cresce com o volume e passa dos limiares do JIT (100 mil e 500 mil) já com algumas centenas de conversas; dali em diante cada chamada gastava mais tempo compilando do que contando. Medido em pg17 com 3 mil conversas: ~1.200 ms com JIT, ~70 ms sem. Corpo, assinatura, `search_path`, `security invoker` e grants inalterados. Prova em `tests/invariants/contagens-em-uma-passada.test.ts`.
--
-- O JIT compensa em consulta analítica longa. Esta roda a cada 30 s por pessoa
-- logada, dura dezenas de milissegundos, e o plano é compilado de novo a cada
-- chamada: a compilação nunca se paga.
--
-- ⚠️ REGRA PARA QUEM VEM DEPOIS: `create or replace function` descarta este
-- ajuste. Quem redefinir `fn_inbox_contagens` leva `set jit = off` junto do
-- `set search_path`. O invariante acima reprova se ele sumir.
--
-- Idempotente: repetir o `alter function` deixa o mesmo valor.

alter function public.fn_inbox_contagens(
  uuid, uuid, uuid, uuid, boolean, uuid, uuid[], text[], boolean, text[], text[],
  uuid[], uuid[], integer
) set jit = off;
