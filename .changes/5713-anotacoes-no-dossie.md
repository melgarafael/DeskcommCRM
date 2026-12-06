---
impacto: capacidade_nova
secao: adicionado
titulo: As Anotações do cliente aparecem no topo do negócio, sem sair do funil
---

Quem decide a próxima conversa pelo quadro agora lê a anotação da equipe sobre o cliente no próprio card aberto: o bloco **Anotações do cliente** fica no topo do negócio, logo abaixo da barra de etapas, acima das seções recolhíveis — no painel lateral e na página inteira do negócio.

É o mesmo campo da lateral do Inbox e da aba Diagnóstico da ficha (`custom_fields.diag_observacoes`): escrever ali aparece nos três lugares, e vice-versa. A edição usa o mesmo caminho de gravação do Inbox — relê a ficha antes do `PATCH` e troca só essa chave, então o que outra pessoa gravou nos outros campos do contato não some.

A régua de permissão é a da aba Diagnóstico: atendente ou acima edita; acompanhamento administrativo só-leitura e contato anonimizado apenas leem. Negócio sem contato vinculado não mostra o bloco. No quadro, a face do card continua como está — a anotação chega junto com o card aberto, sem uma consulta por card.
