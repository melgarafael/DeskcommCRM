---
impacto: nada_mudou
secao: corrigido
titulo: A agenda não oferece mais horário que sobrepõe um compromisso do Google quando a busca termina no meio dele
---

Na consulta de horários, o fim do período pedido corta os **inícios** dos horários oferecidos, mas o último horário possível termina depois desse fim (a duração do atendimento). A leitura da ocupação do Google parava no mesmo ponto do pedido — então um compromisso que começava nesse pedaço final não era lido, e a agenda oferecia um horário que a reserva recusava. O conserto é na **janela de leitura da ocupação**: ela passa a ir até o fim do último horário possível (fim pedido + duração + folga depois), com o mesmo teto da janela de reserva do tipo, e o aviso de cobertura do Google declara exatamente essa janela. O corte dos horários oferecidos não muda, e nada muda na tela.

Refs #5667.
