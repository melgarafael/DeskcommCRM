---
impacto: exige_acao
secao: alterado
titulo: Pedido de uma IA de fora com argumento que a ferramenta não tem agora é recusado
---

Quando um agente de IA de fora (ChatGPT, Claude ou uma integração sua) chama uma ferramenta do CRM pelo MCP com um argumento que ela não tem, o CRM agora recusa e explica. Antes, o argumento era descartado em silêncio e a chamada seguia sem ele. Medido com um agente real: ele pediu a contagem de negócios do mês passando `periodo` e `created_after` para `crm_count_leads`, que não filtra por data, e recebeu o total de todo o histórico, sem nenhum aviso.

O que muda na resposta de `tools/call`:

- **Argumento que a ferramenta não declara:** a chamada volta com `isError: true` e nada é executado. A mensagem diz quais argumentos não existem e quais a ferramenta aceita. Exemplo: `MCP error -32602: Input validation error: Invalid arguments for tool crm_count_leads: unknown argument(s): periodo, created_after. This tool accepts: pipeline_id, stage_id, status, por_etapa.`
- **Valor inválido em argumento que existe** (número fora do limite, texto longo demais): continua recusado, com o mesmo texto de antes.
- **As duas recusas passam a ficar na auditoria,** como falha, com o nome do campo e o tipo do problema. Elas também contam no limite de chamadas por minuto, como as demais.

O que não muda:

- A lista de ferramentas que o agente recebe (`tools/list`) é a mesma.
- Campos que aceitam chaves livres, como `custom_fields`, continuam aceitando.
- A conferência vale para os argumentos da chamada. Dentro de um argumento que é uma lista ou um objeto, uma chave a mais continua sendo tratada como cada ferramenta já tratava.

## Requer atenção

Só precisa agir quem tem uma integração própria ligada ao CRM pelo MCP, e só se ela manda em alguma chamada um argumento que a ferramenta não tem. Essa chamada funcionava, porque o argumento era ignorado, e passa a voltar com erro, sem executar. Antes de atualizar, confira com quem construiu a integração se os argumentos que ela manda são os que cada ferramenta lista. Depois de atualizar, a própria mensagem de erro diz qual argumento sobrou e quais são aceitos.

Quem usa o CRM só pelas telas, ou só o assistente de atendimento do próprio CRM, não precisa fazer nada.
