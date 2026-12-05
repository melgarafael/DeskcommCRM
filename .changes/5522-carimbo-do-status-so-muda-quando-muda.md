---
impacto: nada_mudou
secao: corrigido
titulo: Sessão presa em "Conectando…" volta a avisar e a ser religada sozinha
---

O carimbo `last_status_change_at` era reescrito a cada `session.status`, não só quando o status mudava; num laço de reconexão do WAHA (~180 eventos em 1h35) a idade do status nunca passava do prazo de 5 minutos, e o aviso e o restart automático de `STARTING` preso nunca disparavam. Agora o carimbo só anda em transição real de status (ausente/nulo conta como a primeira), e o `status` continua sendo gravado em todo evento. Contribuição de @webtecnica, a partir da issue #5522.
