---
impacto: nada_mudou
secao: corrigido
titulo: Fechar, liberar ou ligar "IA com o dono" num comentário do YouTube não religa mais a IA
---

O comentário do YouTube vira conversa na Inbox com a IA desligada, porque ali não existe mensagem direta para ela responder. Três ações tiravam esse silêncio: **Fechar** a conversa (quando ela nunca tinha sido escalada), **Liberar** de volta para a fila e ligar **"IA com o dono"**. Agora o próprio banco mantém a IA desligada em toda conversa de comentário, qualquer que seja a ação ou o caminho (tela, API, MCP ou automação), e conversas de comentário que já tinham perdido o silêncio voltam a ficar caladas ao atualizar (migration 9770). As conversas de WhatsApp e dos demais canais continuam voltando ao automático como antes.
