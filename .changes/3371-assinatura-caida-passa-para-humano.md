---
impacto: capacidade_nova
secao: corrigido
titulo: Quando a assinatura do ChatGPT para de responder e não há chave de reserva, a conversa vai para uma pessoa em vez de ficar sem resposta
---

Se a assinatura do ChatGPT atinge o limite de uso — que o provedor informa como "erro de pedido", e não como limite — e a empresa não tem uma chave de API de reserva cadastrada, o agente antes ficava calado: a mensagem do cliente entrava e ninguém respondia, nem a IA nem a equipe, até alguém trocar o provedor à mão. Agora, nesse caso, a conversa é devolvida à fila de atendimento humano, o contato é marcado como atendido por uma pessoa, os lembretes automáticos param e a Central recebe um aviso dizendo que a assinatura parou de responder. Em Agentes › Credenciais dá para reconectar a assinatura ou cadastrar uma chave de reserva; depois disso, o botão "Devolver ao automático" no cabeçalho da conversa devolve o atendimento à IA. O reconhecimento do limite passou a olhar a mensagem do provedor, e não só o código do erro, então um erro de verdade no pedido enviado à IA continua sendo tratado como erro, sem gastar a reserva.

Contribuição de @webtecnica (#3371).
