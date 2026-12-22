---
impacto: capacidade_nova
secao: alterado
titulo: Quando o CRM recusa um pedido feito por uma IA de fora, a resposta agora vem marcada como erro
---

Quem opera a instalação não precisa fazer nada.

Quando um agente de IA de fora (ChatGPT, Claude ou uma integração sua) pede algo pelo MCP e o CRM recusa, a resposta agora sai marcada como erro. Antes, parte dessas recusas voltava com cara de sucesso: o motivo estava escrito no corpo, mas sem a marca, e o agente contava ao dono que "deu certo". Numa medição com um agente real, 13 de 93 respostas eram recusas assim.

O que muda na resposta de `tools/call`:

- **A recusa leva `isError: true`.** Vale para as respostas `{ erro, mensagem }`, `{ permitido: false, motivo }`, `{ resultado_incerto: true }`, `{ error }` e `{ ok: false }`. O corpo é o mesmo de antes: `content` e `structuredContent` continuam trazendo `motivo` e `mensagem`.
- **Falha do banco passa a dizer o nome.** Onde saía `unknown_error`, agora sai o nome do erro quando ele existe. Exemplo: `service_channel_not_found`, que é a empresa sem número de WhatsApp conectado ao agendar um retorno. A falha também passa a ficar no log do servidor, com o mesmo identificador da linha de auditoria.

**Para quem integra pelo MCP:** se o seu cliente trata `isError` como exceção, as recusas acima passam a cair nesse ramo, e não mais no de sucesso. O texto do erro continua sendo o JSON com `motivo` e `mensagem`.

Resposta vazia ("não achei nada") continua sem a marca: é resposta, não recusa. E ainda há recusas que voltam sem `isError`: as que respondem `criado: false`, `marcado: false`, `agendado: false` e parecidas, com `motivo`. Para essas, continue lendo o corpo.
