---
impacto: nada_mudou
secao: corrigido
titulo: Mensagem sem confirmação do canal não é mais enviada em dobro
---

Quando o canal aceitava a mensagem e a resposta se perdia no caminho (demora, queda de conexão ou reinício do sistema), o CRM tratava o envio como falha e podia mandar a mesma mensagem outra vez.

Agora o CRM primeiro tenta confirmar com o canal se a mensagem saiu. Se não houver confirmação, ela aparece na conversa como "Sem confirmação" e não é reenviada sozinha: quem atende confere no aparelho e decide se envia de novo. No WhatsApp por QR code, quando a confirmação chega depois, textos e cartões de contato passam sozinhos para enviados. Se o WhatsApp devolver erro para a mensagem, ela aparece como falha, e não como enviada. Falha comprovada antes do envio, como canal fora do ar, continua sendo repetida como antes.

Propostas e cobranças também passam a avisar quando o envio ficou sem confirmação, em vez de dizer que falhou.

Para quem usa a API ou o conector MCP: a resposta desse caso traz `resultado_incerto: true`, e repetir o pedido com a mesma chave de idempotência não gera um segundo envio.

Você não precisa fazer nada.
