---
impacto: nada_mudou
secao: corrigido
titulo: Devolução ao automático grava a marca da retomada antes de soltar a trava do contato
---

Quando alguém devolvia a conversa para a IA, a função limpava `force_human` do contato primeiro e só gravava a marca `ia_retomada.em` no fim — depois de liberar o dono e conferir a continuidade humana. Entre uma escrita e outra, nenhuma das duas proteções valia: o contato já não estava marcado como "sempre humano" e a conversa ainda não tinha a marca nova, então um turno que já estava rodando continuava autorizado e podia silenciar o bot de novo.

Agora a marca é gravada antes: enquanto a trava está de pé quem barra o turno é o `force_human`, e no instante em que ela cai quem barra é a marca. Não há intervalo com as duas abertas. As duas escritas dizem o mesmo instante, e se a devolução não se completa (marca ligada na corrida, erro de banco, dono que não saiu) a marca é desfeita — a conversa não fica com um `ia_retomada` de uma devolução que não aconteceu e o resto do `metadata` que outros módulos escreveram é preservado.

Contribuição de @webtecnica (#6117).
