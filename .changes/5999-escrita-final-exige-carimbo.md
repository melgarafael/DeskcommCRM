---
impacto: nada_mudou
secao: corrigido
titulo: A conclusão de um job não grava mais por cima do job reaberto pelo mesmo worker
---
Um mesmo worker roda vários jobs ao mesmo tempo, e todos levam o mesmo nome de dono. Quando um job saía das mãos de uma execução (prazo vencido, "Assumir") e voltava ao mesmo worker, só o instante do claim separava a execução antiga da nova. As rotinas que concluem, falham, cancelam ou reagendam o job aceitavam gravar sem esse instante e, sem ele, podiam concluir ou desfazer o trabalho da execução nova. Hoje o instante sempre chega, então nada mudou para quem usa; agora a falta dele é recusada e o job fica com a rotina que recolhe jobs parados, como já acontecia no envio de mensagens. Crédito: @angelusbr.
