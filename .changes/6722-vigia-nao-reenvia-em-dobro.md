---
impacto: nada_mudou
secao: corrigido
titulo: O vigia do WhatsApp não manda de novo a mensagem automática que já saiu ou está no primeiro envio
---

O vigia que reenvia, a cada minuto, as mensagens automáticas (agente de IA, automação, campanha e mensagens do sistema) paradas na fila do WhatsApp via WAHA passa a pegar só a mensagem que de fato esperava o canal voltar. Antes ele reenviava qualquer mensagem na fila havia mais de 30 segundos. Assim, mandava uma segunda vez a mensagem cujo envio só estava lento e também a que o WhatsApp já tinha aceitado sem que o sistema conseguisse marcá-la como enviada. Nos dois casos o cliente recebia a mesma mensagem duas vezes. Agora o vigia reserva a mensagem antes de enviar, e dois vigias rodando ao mesmo tempo não mandam a mesma mensagem. Se o envio falhar antes de chegar ao WhatsApp, ela volta para a fila e sai no minuto seguinte. Se não houver como saber se chegou (o processo caiu com o envio no meio, ou o WhatsApp não respondeu a tempo), a mensagem não é reenviada e aparece como aviso na Central. Esse aviso só vale para mensagens criadas há menos de 24 horas; a que passou disso fica parada sem aviso. Não há ação para quem opera a VPS.
