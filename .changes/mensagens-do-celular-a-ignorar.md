---
impacto: capacidade_nova
secao: adicionado
titulo: Em cada número de WhatsApp, você escolhe textos que a IA ignora quando o celular os envia sozinho
---

Se o celular conectado ao número também está ligado a outro sistema de atendimento, esse sistema pode mandar um aviso automático segundos depois da primeira mensagem do cliente, como «Acabamos de receber seu contato». Para a IA, tudo o que sai do celular é uma pessoa assumindo a conversa, então ela se calava antes de responder à primeira mensagem.

Agora, em Conexões, o cartão de cada número tem «Mensagens do celular a ignorar». Você cadastra os textos do aviso: por padrão, a mensagem vale se contiver o texto, sem diferença de maiúsculas, espaços ou quebras de linha. Dá para usar também expressão regular. Quando uma mensagem enviada pelo celular casa com a lista, a IA continua respondendo. A mensagem fica na conversa, identificada como automação, e não tira o cliente da fila nem conta como resposta.

Quem digitar esse trecho à mão no celular também é ignorado, então use um texto específico, não uma saudação comum. Número com a lista vazia (o padrão) funciona como sempre funcionou. Expressões regulares que poderiam travar o sistema são recusadas ao salvar.

A lista também pode ser lida e alterada pelo MCP (`crm_get_ignored_device_messages` e `crm_set_ignored_device_messages`), só por administradores.
