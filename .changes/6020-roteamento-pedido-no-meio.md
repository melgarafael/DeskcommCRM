---
impacto: nada_mudou
secao: corrigido
titulo: Mensagem do cliente durante a distribuição não trava mais a conversa nem repete o aviso de prazo
---

No rodízio e na distribuição por carga, toda mensagem do cliente numa conversa sem dono pede a distribuição de novo. Quando essa mensagem chegava no instante em que o sistema já processava o pedido anterior da mesma conversa, o resultado do processamento não era gravado: a conversa ficava parada até passarem cinco minutos sem mensagem nova, e o aviso "A IA não passou a conversa no prazo" podia aparecer duas vezes na Central.

Agora o pedido que chega no meio é reconhecido: o processamento guarda o que já decidiu (inclusive que o aviso de prazo já foi dado) e a conversa volta para a fila na hora, para ser reavaliada com a mensagem nova. Nada muda para quem usa a distribuição manual.
