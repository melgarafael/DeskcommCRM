---
impacto: capacidade_nova
secao: corrigido
titulo: Follow-up › gatilho «Etapa do funil» arma também quando o negócio NASCE na etapa
---

O gatilho «Etapa do funil» só escutava o movimento do card (`lead.stage_changed`). Um negócio que a campanha de Prospecção criava já na etapa gatilho, ou que o webhook de entrada abria nela, nascia por `lead.created` e nunca entrava na fila do fluxo: a Fila ficava zerada com os leads parados na etapa, sem erro nenhum.

Agora o nascimento entra pelo MESMO motor do movimento: o `stage_id` do card recém-criado é a etapa de destino, e valem os mesmos portões (agente publicado, follow-up ligado no agente e a pausa da organização) e o mesmo índice de um follow-up vivo por contato. A fila mostra a inscrição com a proveniência «entrou na etapa», e o mesmo evento reprocessado não duplica.

A importação de planilha continua de fora do disparo em massa. É o mesmo corte que o gatilho «Lead criado» já fazia: um arquivo de 400 linhas não vira 400 mensagens proativas de uma vez.

Você não precisa fazer nada para atualizar, mas confira dois efeitos. Se um fluxo «Etapa do funil» está armado na primeira etapa de um funil, ele passa a receber também os negócios que nascem nela, inclusive o card aberto por conversa nova, o cadastro manual e o webhook de entrada. E, quando um negócio novo casa ao mesmo tempo com um fluxo «Lead criado» e com um «Etapa do funil», entra o de etapa: só cabe um follow-up vivo por contato, e o «Lead criado» deixa de falar com esse contato.

Contribuição de @webtecnica, a partir da issue #5501.
