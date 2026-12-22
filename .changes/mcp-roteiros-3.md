---
impacto: capacidade_nova
secao: adicionado
titulo: O manual do servidor MCP ganhou dois roteiros, ajustar o assistente de IA e marcar retornos, e o de diagnóstico passou a listar o que cala o assistente
---

Quem liga uma IA de fora ao sistema pelo servidor MCP recebe o manual de operação pela ferramenta `crm_get_guide`. Nesta versão ele ganhou dois roteiros e teve dois corrigidos.

- **Ajustar as instruções de um assistente de IA** (novo). A ordem que a IA de fora segue: ler a versão no ar, gravar um rascunho, testar, mostrar a diferença e só publicar quando a pessoa pedir. Diz também como voltar atrás, o que continua sendo feito só na tela e como o sistema escolhe qual assistente responde quando há mais de um.
- **Retornos e follow-up** (novo). A diferença entre marcar um retorno para um contato e inscrevê-lo num fluxo já publicado, o que cada chamada exige, as recusas e o que continua sendo feito na tela Follow-ups.
- **O assistente de IA não responde** (corrigido). Passou a listar os motivos que calam o assistente, entre eles o período de teste do canal, dizendo quais as leituras mostram, quais só a tela mostra e que nenhum deles é caso para quem administra o servidor. Diz também que, sem chave de IA cadastrada, o conserto é na tela Credenciais.
- **Fila e atenção do dia** (corrigido). Manda conferir se o token escreve antes de oferecer qualquer ação; com token só de leitura, a IA relata e não oferece.
- **Retrato do funil** (corrigido). Acompanha o comportamento atual do servidor: argumento que a ferramenta não conhece é recusado.
- **Índice do manual.** Quando o token só lê, o índice (`crm_get_guide` sem argumentos) traz, junto do papel do token, o campo `seu_token.regra`, que diz para não oferecer ação que grava. Com token que escreve, o índice é o mesmo de antes.

Os roteiros são texto fixo, igual para toda empresa, e nenhuma permissão mudou: publicar um assistente por token continua pedindo token de administrador que escreve. Não há nada a fazer.
