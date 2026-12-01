---
impacto: nada_mudou
secao: corrigido
titulo: Contato novo com número sem WhatsApp não deixa mais uma conversa vazia na Inbox
---

Ao cadastrar um contato pelo "Novo contato" com um número que não tem conta no WhatsApp, a ficha era salva e uma conversa vazia nascia na Inbox, mesmo com o aviso "Este número não tem WhatsApp." na tela. Agora o sistema pergunta ao canal antes de abrir a conversa: se o canal responde que o número não existe, a ficha é salva e a conversa não é criada. Se o canal não responde (fora do ar, sem conexão), a conversa abre como antes. A resposta do `POST /api/v1/contacts` passa a trazer o campo `conversa`, que diz se a conversa foi aberta e, se não foi, o motivo; os campos que já existiam não mudam. Conserto de @webtecnica, a partir da issue #5335.
