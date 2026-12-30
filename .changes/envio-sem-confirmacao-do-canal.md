---
impacto: capacidade_nova
secao: corrigido
titulo: Mensagem sem confirmação do canal não é mais enviada em dobro
---

Quando o canal aceitava a mensagem e a resposta se perdia no caminho (demora, queda de conexão ou reinício do sistema), o CRM tratava o envio como falha e podia mandar a mesma mensagem outra vez.

Agora o CRM primeiro tenta confirmar com o canal se a mensagem saiu. Se não houver confirmação, ela aparece na conversa como "Sem confirmação" e não é reenviada sozinha: quem atende confere no aparelho e decide se envia de novo. No WhatsApp por QR code, quando a confirmação chega depois, textos e cartões de contato passam sozinhos para enviados. Se o WhatsApp devolver erro para a mensagem, ela aparece como falha, e não como enviada. Falha comprovada antes do envio, como canal fora do ar, continua sendo repetida como antes.

Propostas e cobranças também passam a avisar quando o envio ficou sem confirmação, em vez de dizer que falhou.

Para quem usa a API, o conector MCP ou os webhooks: se a sua integração lê o resultado de um envio, ela vai passar a ver também o campo `resultado_incerto: true` e os valores `envio_incerto` e `atendimento_mudou` em `error_code`. Se ela lê `status`, uma mensagem que ficava parada em `queued` sem motivo passa a `failed` depois de 10 minutos, com o evento `message.failed`. Outros valores podem aparecer no futuro. Repetir o pedido com a mesma chave de idempotência não gera um segundo envio.

Você não precisa fazer nada.
