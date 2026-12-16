---
impacto: nada_mudou
secao: corrigido
titulo: Erro 400 da assinatura passa a mostrar o corpo da recusa
---

Quando o provedor respondia 400 sem que o SDK reconhecesse o formato do corpo, a tela de Execuções registrava só "Bad Request". Agora, nesse caso, a mensagem inclui o corpo da recusa, já sem segredos e limitada ao tamanho que a tela mostra. Com isso a classificação da queda também enxerga a frase de limite de uso da assinatura quando ela vem só no corpo, e a chamada cai para a chave de reserva em vez de ser tratada como pedido inválido. Nada muda quando a mensagem do provedor já traz o motivo.
