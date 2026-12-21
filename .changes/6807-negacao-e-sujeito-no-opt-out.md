---
impacto: nada_mudou
secao: corrigido
titulo: Negação com sujeito de terceira pessoa não bloqueia mais o contato como opt-out
---

Frases que descrevem que uma terceira pessoa NÃO para de mandar mensagem — "Esse cliente não para de mandar mensagem", "Ele não para de me ligar" — gravavam `is_blocked` e bloqueavam quem as escreveu. Agora elas não bloqueiam e passam a chamar uma pessoa da equipe quando a conversa é atendida pela IA: na forma, elas não se separam de "essa loja não para de me mandar mensagem", que é queixa contra a própria empresa. Em conversa sem agente, não bloqueiam e não geram aviso. "Não para de me mandar mensagem" sem sujeito, "Para de mandar mensagem" e o relato de pedido de terceiro ("Meu marido pediu pra parar de mandar mensagem") seguem bloqueando. Nada a fazer em quem já usa o produto; contatos que já estejam bloqueados por essas frases não são alterados por esta correção.

Refs #6807.
