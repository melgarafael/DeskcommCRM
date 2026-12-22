---
impacto: capacidade_nova
secao: adicionado
titulo: O servidor MCP passa a entregar o manual de operação a quem conecta
---

Quem ligava um agente de IA ao CRM pelo MCP recebia a lista de ferramentas e nenhuma orientação sobre por onde começar. Agora a conexão traz um bilhete curto de instruções e uma ferramenta de leitura nova, `crm_get_guide`. Sem argumentos ela devolve o índice de roteiros, a versão em execução e o papel do token; com `topico` devolve um roteiro com a ordem das chamadas, os argumentos e o que cada resposta significa. Esta versão traz dois roteiros: `inventario` (o que a instalação tem e em que estado está) e `fila-e-atencao` (o que precisa de atenção agora, atribuir conversa e criar tarefa).

O texto é fixo da versão e igual para toda empresa. A resposta traz só o manual, a versão e o papel do próprio token. A ferramenta pede o escopo `mcp:read`, não entra na lista de capacidades do assistente que atende clientes, e cada leitura fica registrada na auditoria como a das demais ferramentas.

Se a sua integração lê `serverInfo.version` na resposta do `initialize`: o campo deixa de ser o valor fixo `0.1.0` e passa a trazer a versão do produto em execução. A lista de ferramentas (`tools/list`) ganha um item, o primeiro.
