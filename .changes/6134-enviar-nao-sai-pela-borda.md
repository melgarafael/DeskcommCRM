---
impacto: nada_mudou
secao: corrigido
titulo: No Inbox a 768 px o «Enviar» do compositor não sai mais pela borda
---

A 768 px — tablet com a barra lateral aberta — a coluna da conversa fica com 180 px e a linha de ações do compositor com 156 px, enquanto só os botões de 44 px e os vãos já somam 208 px. A linha não quebrava, então o excedente saía pela direita e o «Enviar» terminava fora da tela, sem nem responder ao toque.

A linha passa a quebrar: o campo e a ação de envio descem juntos para a segunda linha quando não cabem ao lado dos ícones, e continuam na mesma linha quando cabem (a 1023 px o desenho é exatamente o de antes). O alvo de toque de 44 px não muda.

Contribuição de @webtecnica (#6134).
