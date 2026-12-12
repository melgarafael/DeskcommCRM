---
impacto: nada_mudou
secao: corrigido
titulo: As idas e voltas da conexão viram UM aviso na Central, com a contagem de quedas
---

Quando a conexão oscilava, cada transição abria um aviso novo na Central: eram 18 avisos em 52 minutos para o mesmo número, e 68 em um mês. A causa era a definição de episódio — ele ERA o status, então `FAILED` e `SCAN_QR_CODE` do mesmo tropeço contavam como dois problemas, e a primeira volta a `WORKING` encerrava o episódio e liberava o próximo aviso.

Agora o episódio é um só: começa quando a conexão sai de `WORKING` e termina quando ela completa **10 minutos seguidos** em `WORKING`. Dentro dele, cada nova queda **atualiza o mesmo item** — o estado atual e "N quedas desde HH:MM" —, e o aviso de QR e o de conexão fora do ar dividem o mesmo item em vez de abrirem dois. Passados os 10 minutos estáveis, o item fecha sozinho e a queda seguinte é um aviso novo.

Quem já está com um aviso aberto não perde nada: a atualização adota o episódio que estava em curso. O canal são e a primeira queda continuam exatamente como eram, e o aviso do número de pé com defeito (restrição, "não recebe") segue fechando na primeira medida limpa, sem esperar os 10 minutos.

Contribuição de @webtecnica (#6098).
