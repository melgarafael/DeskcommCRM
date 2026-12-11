---
impacto: nada_mudou
secao: corrigido
titulo: Evento da fila interna não roda em dobro nem tem o desfecho sobrescrito quando o tratamento demora
---
Quando o tratamento de um evento da fila interna passava de 10 minutos, ou quando dois drenos da fila rodavam ao mesmo tempo, um dreno podia tomar o evento de outro que ainda o tratava: o tratamento rodava duas vezes, e quem terminava por último gravava o seu desfecho por cima — um evento concluído voltava para a fila, perdia o registro de quem já o tinha tratado, a contagem de tentativas voltava para trás, e um evento já dado como morto (com aviso na Central) era marcado como concluído. Agora o dreno só devolve à fila o evento que continua parado há mais de 10 minutos, e só grava o desfecho quem ainda é dono do evento; quem perdeu a posse registra um aviso no log e não grava nada. Crédito: @angelusbr.
