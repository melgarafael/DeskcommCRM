---
impacto: nada_mudou
secao: corrigido
titulo: Pausar a IA no meio de um passo de follow-up interrompe as mídias restantes, em vez de deixá-las sair
---

Um passo de follow-up com várias mídias sai como várias mensagens, com o intervalo anti-ban entre elas. O silêncio da conversa era conferido uma única vez, antes da primeira mensagem — então pausar a IA (sem ninguém assumir a conversa) no meio do passo não segurava as seguintes: o restante das mídias chegava ao cliente depois da pausa.

Agora o passo reconfere a mesma régua do começo do turno antes de cada mensagem: com a IA pausada, as restantes não saem. O que já foi entregue fica entregue, e o passo continua pendente para a reconferência — a inscrição não é cancelada, e o passo não é contado como enviado antes da hora. A pausa da política do fluxo que encerra `cancel` continua encerrando; a opção "enviar mesmo com a conversa atribuída" continua valendo, porque a conferência é a mesma função do portão do começo do passo.

Quando a IA é liberada fora do horário de envio, ou o texto colide com a trava de repetição, o passo espera e depois retoma da primeira mensagem que falta. O que já chegou ao cliente não é enviado de novo.

Contribuição de @webtecnica (#6207), a partir do relato de @angelusbr (#6130).
