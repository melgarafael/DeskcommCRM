---
impacto: nada_mudou
secao: corrigido
titulo: Mensagem do canal Datafy que ficou arquivada por falha transitória volta a ser processada pelo replay
---

Quando a ingestão de uma mensagem do canal Datafy falhava de um jeito que repetir resolve — por exemplo, com o banco recusando a gravação —, a rota arquivava a entrega como `error` e respondia 503 com `Retry-After`, mas o `webhook-replay` só recolhia a falha transitória do canal por QR (Waha). Se as reentregas do parceiro não chegassem a tempo, a mensagem ficava só no arquivo e não entrava no CRM. Agora a linha transitória do Datafy é arquivada com o prefixo `transitoria:` e o replay a reprocessa pela mesma ingestão da rota, gravando a mensagem uma única vez; reentrega que colide com a chave única continua tratada como duplicata. Erro permanente do Datafy (`ingestao:`, sem `transitoria:`) não é recolhido, e os caminhos do Waha e do Zernio continuam como antes.
