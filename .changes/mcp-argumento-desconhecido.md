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

- Quem usa o n8n não precisa mexer em nada. Os quatro argumentos que o nó de agente do n8n põe sozinho em toda chamada (`sessionId`, `action`, `chatInput` e `toolCallId`) continuam sendo ignorados.
- O que cada ferramenta publica sobre os próprios argumentos em `tools/list` é o mesmo.
- Campos que aceitam chaves livres, como `custom_fields`, continuam aceitando.
- A conferência vale para os argumentos da chamada. Dentro de um argumento que é uma lista ou um objeto, uma chave a mais continua sendo tratada como cada ferramenta já tratava.

## Requer atenção

Só precisa agir quem tem uma integração ligada ao CRM pelo MCP que manda, em alguma chamada, um argumento que a ferramenta não tem. Essa chamada funcionava, porque o argumento era ignorado, e passa a voltar com erro, sem executar. Quem usa o CRM só pelas telas, só o assistente de atendimento do próprio CRM, ou o n8n sem argumento inventado por conta própria, não precisa fazer nada.

Se uma integração parar depois de atualizar:

1. Leia a mensagem de erro que ela recebeu. Ela traz o nome do argumento que sobrou (`unknown argument(s): ...`) e a lista dos que a ferramenta aceita.
2. Se dá para corrigir a integração, tire esse argumento da chamada.
3. Se não dá, porque é o programa usado na integração que acrescenta o argumento sozinho, abra o arquivo `.env` da instalação, acrescente a linha `MCP_UNKNOWN_ARGUMENTS=ignore` e recrie o app (o comando está em `docs/runbooks/deploy.md`). O CRM volta a ignorar argumento a mais, como fazia antes. Valor inválido continua recusado.
4. Abra uma issue no repositório do DeskComm com o nome do argumento e o programa que o manda. Ele entra na lista do que o CRM ignora sozinho, e a linha do `.env` deixa de ser necessária.
