---
impacto: nada_mudou
secao: corrigido
titulo: A nova tentativa do agente e o vigia do WhatsApp não mandam a mesma mensagem duas vezes
---

Quando uma mensagem automática fica na fila esperando o canal (agente de IA, follow-up, campanha), quem a envia depois pode ser a nova tentativa do próprio agente ou o vigia que roda a cada minuto. Antes, a nova tentativa mandava a mensagem sem reservá-la. Se o vigia pegasse a mesma mensagem no mesmo minuto, o cliente a recebia duas vezes. Agora a nova tentativa reserva a mensagem do mesmo jeito que o vigia, e só quem a reservou envia. Se o vigia já estiver enviando, a nova tentativa não manda, e o agente volta a conferir a mensagem mais tarde. O envio adiado pela agenda continua saindo na tentativa seguinte, e o vigia não o antecipa. O reenvio manual pela tela e o reenvio depois de o canal pedir para desacelerar não mudam. Não há ação para quem opera a VPS.
