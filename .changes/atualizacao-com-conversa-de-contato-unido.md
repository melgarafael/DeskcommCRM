---
impacto: nada_mudou
secao: corrigido
titulo: A atualização não acusa mais erro por conversa de contatos unidos
---

Quando dois contatos com conversa no mesmo número eram unidos, cada atualização do sistema mostrava `duplicate key value violates unique constraint "uniq_conversations_1to1_per_contact_session"`. O erro também impedia que outras conversas fossem levadas ao contato certo. Nada se perdia, e não é preciso fazer nada.
