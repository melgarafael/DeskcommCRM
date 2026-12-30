---
impacto: nada_mudou
secao: corrigido
titulo: Follow-up bloqueado decide igual no cron e no worker
---

Antes, um envio de texto fixo barrado podia terminar em estados diferentes
conforme o caminho que pegava o job: com política `allow`, o worker cancelava a
inscrição enquanto o cron adiava; com política `pause` em opt-out de IA ou
contato interno, o worker adiava para sempre enquanto o cron encerrava. Agora
os dois caminhos usam a mesma decisão. Nada a fazer do seu lado.

Refs #7434. Contribuição de @lwy785050-blip.
