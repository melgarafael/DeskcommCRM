---
impacto: nada_mudou
secao: corrigido
titulo: Contador do topo em Solicitações de LGPD dizia 25 com o filtro de SLA mostrando 17 linhas
---

Em **LGPD › Solicitações**, com o filtro de **SLA** ligado a lista encolhia mas o
contador do topo continuava anunciando o total sem o filtro (medido: 25 no topo e
17 linhas na tela). O filtro de SLA é aplicado depois do corte da página, então a
rota não tem um total filtrado para devolver; agora o contador diz que o número é
o **total sem filtro de SLA** nesse caso, em vez de se apresentar como se fosse a
contagem da lista filtrada. Sem o filtro de SLA, o texto continua igual.
