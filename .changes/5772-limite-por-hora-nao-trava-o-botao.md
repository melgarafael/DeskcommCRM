---
impacto: nada_mudou
secao: corrigido
titulo: Botão que bate num limite por hora mostra o aviso em vez de travar
---
Quando uma ação batia num limite por hora — como o envio de teste do aviso de agendamento, que aceita três por hora —, o servidor pedia para esperar uma hora antes de tentar de novo, e a tela obedecia: o botão ficava girando pela hora inteira, sem aviso e sem erro, e parecia travado.

Agora a tela só espera sozinha quando o servidor pede poucos segundos. Pedido de espera mais longo vira, na hora, o aviso de limite que a tela já sabia mostrar ("você já mandou três testes nesta hora…"), e a pessoa decide quando tentar de novo. As esperas curtas continuam iguais, inclusive a do discador de voz, que pede três segundos enquanto a conexão volta. Nenhuma configuração é necessária.
