---
impacto: nada_mudou
secao: alterado
titulo: A busca por e-mail do contato e pela prévia da conversa passa a usar índice
---

As duas buscas que ainda liam a tabela inteira quando a consulta vinha de um token de integração (o agente, o MCP) agora têm índice de trigrama: o e-mail da ficha e a prévia da última mensagem da conversa. Eram os dois últimos braços de um `ou` cujos outros lados — nome, telefone e endereço — já tinham índice; com um braço sem índice, o banco desistia de todos e varria a organização.

Numa base de 40 mil contatos e 20 mil conversas, a busca por um termo que casa uma ficha caiu de 51 ms para 0,2 ms, e a da prévia, de 9 ms para 0,1 ms. O resultado devolvido é o mesmo.

Nada muda na tela: com a sessão da pessoa, a regra de visibilidade continua impedindo o banco de usar esses índices antes de decidir o que ela pode ver. O ganho é do caminho com token — e tirar o casamento de dentro dessa regra é assunto de outra mudança.

Contribuição de @webtecnica, a partir da #4326.
