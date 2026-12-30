---
impacto: capacidade_nova
secao: adicionado
titulo: Uma opção do menu de atendimento pode entregar a conversa a um agente de IA
---

O menu de atendimento sem IA ganha a opção do tipo `agente`, com o `agent_id` de um agente. O cliente recebe a lista numerada sem gasto de IA e, ao escolher aquela opção, quem responde é o agente indicado, que continua com a conversa nas mensagens seguintes. Se o cliente voltou depois de um atendimento passado a uma pessoa e já fechado, a escolha libera a IA de novo; uma pausa feita por alguém da equipe continua valendo.

O agente precisa estar publicado e ser membro do roteador ativo do número, com a opção de manter o mesmo agente ligada. Quando ele não pode atender (pausado, sem publicação ou fora do roteador), o cliente segue para a fila de atendimento. A opção é escrita em `settings.menu_de_atendimento`, que ainda não tem tela de edição. Quem já usa o menu não percebe mudança.

Refs #4594. Contribuição de @tdressano.
