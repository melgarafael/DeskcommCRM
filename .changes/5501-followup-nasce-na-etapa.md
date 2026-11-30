---
impacto: nada_mudou
secao: corrigido
titulo: Follow-up › gatilho «Etapa do funil» arma também quando o negócio NASCE na etapa
---

O gatilho «Etapa do funil» só escutava o movimento do card (`lead.stage_changed`).
Um negócio que a campanha de Prospecção criava já na etapa gatilho, ou que o
webhook de entrada abria nela, nascia por `lead.created` e nunca entrava na fila
do fluxo — a Fila ficava zerada com os leads parados na etapa, sem erro nenhum.

Agora o nascimento entra pelo MESMO motor do movimento: o `stage_id` do card
recém-criado é a etapa de destino, e valem os mesmos portões (agente publicado,
follow-up ligado no agente e a pausa da organização) e o mesmo índice de um
follow-up vivo por contato. A fila mostra a inscrição com a proveniência
«entrou na etapa», e o mesmo evento reprocessado não duplica.

A importação de planilha continua de fora do disparo em massa — é o mesmo corte
que o gatilho «Lead criado» já fazia: um arquivo de 400 linhas não vira 400
mensagens proativas de uma vez.

Contribuição de @webtecnica, a partir da issue #5501.
