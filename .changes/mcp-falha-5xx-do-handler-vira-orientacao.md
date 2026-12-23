---
impacto: nada_mudou
secao: corrigido
titulo: Ferramentas do MCP e do assistente: o que a resposta diz quando a execução termina em erro de status 500 ou maior
---

Quem opera a instalação não precisa fazer nada.

Quando a execução de uma ferramenta do MCP termina num erro da API de status 500 ou maior, a resposta traz uma orientação no lugar da mensagem do erro, salvo nos casos listados no fim:

- em ferramenta de leitura, a mensagem diz que não foi possível concluir agora e que é para tentar de novo em instantes e, se repetir, informar o `request_id` a quem administra a instalação;
- nas outras ferramentas, a mensagem diz que não foi possível concluir, que dali não dá para saber se algo foi gravado e que é para conferir antes de repetir. Ela traz o `request_id`.

Quando a resposta traz a orientação, a mensagem do erro fica no log do servidor (os primeiros 500 caracteres), na linha `[mcp] a ferramenta não concluiu`, com o nome da ferramenta em `onde` e o `request_id` da chamada. A linha de auditoria da chamada guarda o mesmo texto da resposta.

No atendimento pelo assistente, a mesma regra vale para a mensagem que a auditoria guarda e, quando o resultado da ferramenta leva a mensagem da exceção, para o que o assistente recebe.

Em `crm_get_channel_status`, a leitura dos canais que falha deixa de responder "Não foi possível ler o estado dos canais." e passa a responder com a mensagem que outras ferramentas já usam para falha interna, a de tentar de novo em instantes e, se repetir, informar o `request_id`; ou com o nome do erro, quando o texto dele é só um nome. O detalhe fica no log, na mesma linha de antes.

O que a resposta traz como antes:

- quando a execução termina num erro de status abaixo de 500, a mensagem do erro;
- quando a mensagem do erro é só um nome, o nome. O erro criado sem mensagem tem o próprio código como mensagem, e um código como `internal_error` sai como está;
- quando o erro de status 500 ou maior tem a mensagem marcada no código como escrita para quem chamou, a mensagem inteira. Um exemplo é a resposta de `crm_archive_stage` "Não consegui mover os negócios de «…». A etapa continua no quadro — tente de novo.", com o nome da etapa no lugar das reticências.
