---
impacto: nada_mudou
secao: alterado
titulo: O que o atendimento da IA deixa gravado ao terminar uma resposta passa a morar num módulo próprio
---

Ao terminar uma resposta, o agente guarda o resumo da conversa, aciona o Operador, registra a novidade na linha do tempo do negócio e recalcula a nota dele. Se o contato está bloqueado, encerra o atendimento; se o número atingiu o limite de envios do dia, deixa a mensagem para a próxima abertura e avisa a equipe quando há sinal de urgência. Tudo isso continua igual, na mesma ordem e com os mesmos avisos: a mudança é só de organização do código, que saiu do arquivo principal do turno para a pasta `fim/`, agora com testes que conferem cada um desses registros no banco. Não há ação para quem opera a VPS.

Contribuição de @angelusbr (#636).
