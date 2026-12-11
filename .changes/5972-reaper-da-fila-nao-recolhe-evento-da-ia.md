---
impacto: nada_mudou
secao: corrigido
titulo: A fila de eventos não recolhe mais o despacho da IA que ainda está sendo tratado
---
A rotina que devolve à fila os eventos parados há mais de 10 minutos alcançava também os eventos que ela não trata, como o despacho da IA (que tem rotina própria). Quando o turno da IA demorava mais que isso para gravar o desfecho, a rotina gastava uma tentativa de um evento ainda em atendimento e, na última tentativa, o marcava como morto e abria na Central o aviso crítico "Uma tarefa automática parou de tentar", com a resposta ao cliente já na fila. Agora ela só devolve à fila os eventos dos tipos que ela mesma trata. Crédito: @angelusbr.
