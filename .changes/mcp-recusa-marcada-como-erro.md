---
impacto: exige_acao
secao: alterado
titulo: Parte das recusas do CRM a pedidos de uma IA de fora agora vem marcada como erro
---

Quando um agente de IA de fora (ChatGPT, Claude ou uma integração sua) pede algo pelo MCP e o CRM recusa, parte dessas respostas agora sai marcada como erro. Antes, elas voltavam com cara de sucesso: o motivo estava escrito no corpo, mas sem a marca, e o agente podia contar ao dono que "deu certo".

O que muda na resposta de `tools/call`:

- **Estas recusas passam a levar `isError: true`:** as que respondem `{ erro, mensagem }` com `erro` em texto, `{ permitido: false, motivo }`, `{ error }` ou `{ ok: false }`. O corpo é o mesmo de antes: `content` e `structuredContent` continuam trazendo o motivo e a mensagem.
- **Falha do banco passa a dizer o nome.** Onde saía `unknown_error`, agora sai o nome do erro quando ele existe. Exemplo: `service_channel_not_found`, que é a empresa sem número de WhatsApp conectado ao agendar um retorno. A falha também passa a ficar no log do servidor, com o mesmo identificador da linha de auditoria.

O que continua SEM a marca, e por isso ainda precisa ser lido no corpo da resposta:

- **Resultado incerto** (`resultado_incerto: true`). O CRM não sabe se o pedido chegou a ser feito no sistema de fora. Não é recusa, e repetir o pedido pode duplicar. Confira antes de tentar de novo.
- **Resposta vazia** ("não achei nada"). É resposta, não recusa.
- **Recusas em outros formatos.** As que respondem com um verbo em `false` e um `motivo`, como `{ marcado: false, motivo, mensagem }`: os verbos que achamos são `agendado`, `atualizado`, `cancelado`, `confirmado`, `criado`, `encerrado`, `gravado`, `inscrito`, `marcado`, `proposta_criada`, `registrado` e `remarcado`. E as que respondem `{ erro: { codigo, mensagem } }`, com `erro` como objeto. Esta lista saiu de uma busca nas ferramentas e pode não estar completa.

## Requer atenção

Só precisa agir quem tem uma integração própria ligada ao CRM pelo MCP, e só se ela trata resposta com erro de um jeito diferente de resposta com sucesso (por exemplo, para o fluxo ou tenta de novo). Nessa integração, as recusas que passam a levar a marca caem agora no caminho de erro; antes caíam no de sucesso. O motivo da recusa continua no mesmo lugar. Antes de atualizar, confira com quem construiu a integração se ela segue lendo esse motivo.

Quem usa o CRM só pelas telas, ou só o assistente de atendimento do próprio CRM, não precisa fazer nada.
