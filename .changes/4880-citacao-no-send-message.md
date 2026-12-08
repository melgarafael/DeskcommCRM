---
impacto: capacidade_nova
secao: adicionado
titulo: O agente responde citando a mensagem que o cliente mandou
---

Quando o cliente pergunta "e aquele link que você mandou?", o agente agora consegue responder **citando** a mensagem original: no WhatsApp, a resposta sai com o trecho dela em cima, e um toque leva o cliente de volta à mensagem.

A ferramenta de envio do agente ganhou o campo opcional `citando`, com o rótulo curto que o histórico de cada mensagem já passa a trazer. A citação é **opcional e nunca condição do envio**: sem o campo, a mensagem sai exatamente como saía; com um rótulo que não resolve (mensagem apagada, de outra conversa, ou um histórico que mudou), a resposta sai solta e o motivo fica no log do atendimento. A única recusa é a do canal que não sabe citar (o adapter dele não lê a citação) — nesse caso o agente é avisado e reenvia sem o campo, em vez de achar que citou.

Nada a configurar.

Contribuição de @webtecnica (#4880).
