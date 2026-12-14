---
impacto: nada_mudou
secao: alterado
titulo: As regras que decidem se o agente atende uma mensagem passam a morar num módulo próprio
---

Antes de responder, o agente confere se o contato faz parte do público dele, se a mensagem tem a palavra-chave configurada, se está dentro do horário de funcionamento e se já passou o intervalo mínimo desde a última resposta. Essas quatro regras saíram do arquivo principal do atendimento para a pasta `portoes/`. Elas continuam iguais, na mesma ordem e com os mesmos avisos: a mudança é só de organização do código, com testes que conferem cada uma no banco. Não há ação para quem opera a VPS.

Contribuição de @angelusbr (#636).
