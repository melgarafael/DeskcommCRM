---
impacto: nada_mudou
secao: corrigido
titulo: Juntar fichas não trava mais com o descarte de um follow-up da ficha absorvida
---

Quando o worker descartava o turno de follow-up de uma ficha no mesmo instante em que alguém juntava essa ficha com outra, o banco podia derrubar uma das duas operações por impasse entre elas: o descarte travava primeiro o job e só depois a ficha, e a junção travava primeiro as fichas e só depois os jobs. Agora o descarte pede a trava da ficha antes de tocar no job, na mesma ordem que a junção usa, então as duas esperam a vez em vez de se cruzarem.

O efeito prático de quem perdia era silencioso: a junção podia voltar com erro na tela, e o descarte podia terminar sem registrar o aviso na Central nem o histórico da ficha. Nenhum dos dois acontece mais por essa causa.

Relatado na comunidade (#6126).
