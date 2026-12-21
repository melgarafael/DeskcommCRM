---
impacto: nada_mudou
secao: corrigido
titulo: Negação e pedido relatado de terceiro não bloqueiam mais o contato como opt-out
---

Frases que descrevem que alguém NÃO para de mandar mensagem — "Esse cliente não para de mandar mensagem", "Ele não para de me ligar" — e frases que relatam o pedido de outra pessoa — "O cliente pediu para parar de ligar" — gravavam `is_blocked` e bloqueavam o contato como se fosse pedido de descadastro de quem escreve. Agora a detecção de opt-out reconhece a negação imediatamente antes de "para" e o relato de terceiro ("pediu para"/"pede para"/"pediu pra"/"mandou para" antes de "parar de"), e essas frases não bloqueiam nem escalam para humano. Pedidos reais como "Para de mandar mensagem" e os demais controles seguem bloqueando. Nada a fazer em quem já usa o produto; contatos que já estejam bloqueados por essas frases não são alterados por esta correção.

Refs #6807.
