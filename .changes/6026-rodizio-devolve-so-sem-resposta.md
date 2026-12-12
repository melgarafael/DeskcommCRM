---
impacto: nada_mudou
secao: corrigido
titulo: A devolução ao rodízio não tira mais a conversa de quem acabou de responder
---
Com o prazo de devolução ligado (`unanswered_return_minutes`), o cron lia a última resposta humana e, um instante depois, soltava o dono conferindo só quem ele era. Uma resposta enviada nesse intervalo, pela tela ou pelo celular, não era vista, e a conversa voltava à fila logo depois de a pessoa responder. Também passava a conversa transferida e devolvida à mesma pessoa nesse intervalo. Agora a resposta e a entrega são conferidas de novo no mesmo passo que solta o dono. Nada muda para quem não ligou o prazo. Crédito: @angelusbr.
