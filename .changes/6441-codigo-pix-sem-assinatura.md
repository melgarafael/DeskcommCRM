---
impacto: capacidade_nova
secao: corrigido
titulo: Código Pix copia e cola sai sem o nome do atendente na frente
---

Com **Assinar as mensagens dos atendentes** ligada, toda mensagem de texto sai com o nome de quem enviou na primeira linha. Quando a mensagem era um código Pix copia e cola, o cliente copiava o nome junto e o código não colava no aplicativo do banco.

Agora, quando a mensagem é só um código Pix válido, ela sai sem a assinatura: no envio e na edição, para atendente e para IA, em qualquer canal. O sistema reconhece o código pela conferência do próprio padrão do Pix (o começo, o fim e o dígito verificador), então texto comum continua assinado, e também o código que vai junto de outra frase na mesma mensagem.

Para o código chegar limpo, mande-o sozinho numa mensagem. Quem não usa a assinatura não vê diferença. Nenhuma ação necessária na VPS.

Pedido da comunidade (#6441).
