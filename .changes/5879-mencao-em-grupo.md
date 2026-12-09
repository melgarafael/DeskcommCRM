---
impacto: capacidade_nova
secao: adicionado
titulo: Mencionar participantes, ou o grupo todo, ao responder em grupo do WhatsApp
---

Em conversa de grupo do WhatsApp conectado por QR, digitar `@` na resposta abre a lista de participantes do grupo, com **todos** no topo. Escolher alguém escreve `@Nome` no campo; ao enviar, a menção sai de verdade no WhatsApp: fica destacada e notifica a pessoa. **todos** menciona cada participante atual do grupo. Antes, o `@` da resposta não abria lista, e um `@Fulano` digitado saía como texto comum, sem notificar ninguém. Quem precisava marcar alguém tinha de mandar pelo celular.

A lista vem do WhatsApp na hora em que o menu abre: quem entrou ou saiu do grupo pelo celular já aparece certo. O nome de cada participante é o do contato no CRM; quem não é contato aparece pelo telefone. A mensagem enviada mostra os nomes na conversa e na lista da Inbox, como as menções recebidas já mostravam. O reenvio de uma mensagem que falhou marca as mesmas pessoas.

Na API, o envio aceita o campo opcional `mentions`, uma lista com o identificador de cada participante (`<dígitos>@lid` ou `<dígitos>@c.us`), e a nova rota `GET /api/v1/conversations/{id}/group-members` lista os participantes. Conversa individual, outros canais e mensagens sem menção continuam iguais. Nenhuma ação necessária na VPS.

Contribuição de @guilhermeaa91-projects (#5879).
