---
impacto: nada_mudou
secao: corrigido
titulo: A reentrega de um aviso de LGPD da Nuvemshop não cria mais um segundo pedido de titular
---

A Nuvemshop reenvia o mesmo aviso de LGPD (apagar os dados de um cliente, apagar os dados da loja ou pedir os dados de um cliente) até receber resposta, por até 48 horas. Cada reenvio criava um pedido LGPD novo para o mesmo titular e disparava de novo o apagamento. Agora o reenvio é reconhecido: se o primeiro aviso já virou pedido, a resposta é de sucesso e nada se repete; se o primeiro ainda está sendo processado, a resposta pede nova tentativa, para que o pedido não se perca caso o primeiro falhe; se o primeiro falhou, o reenvio refaz o trabalho. Um pedido novo e legítimo do mesmo cliente ou da mesma loja, depois de 72 horas, continua virando pedido. Quem atualiza e já tinha avisos repetidos gravados tem as repetições limpas na atualização (fica o primeiro de cada aviso). Nada muda na tela nem na configuração.

Contribuição de @tadatrolai (#6504), sobre o relato de @angelusbr na #6446. O caso do reenvio que chega com o primeiro ainda em processamento e o teste contra o banco real vieram de @webtecnica (#6529).
