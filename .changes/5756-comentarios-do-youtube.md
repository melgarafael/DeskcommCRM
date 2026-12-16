---
impacto: capacidade_nova
secao: adicionado
titulo: O comentário do YouTube vira conversa na Inbox, com a IA desligada
---

O canal do YouTube, que já estava no catálogo de Redes sociais pela porta intermediada, agora entrega **comentários de um vídeo como conversas na Inbox**. Em **Redes sociais**, o canal de comentários ganha o campo para colar o link ou o id do vídeo e a ação **Ler comentários do vídeo**: cada comentário lido vira um contato do autor, uma conversa do canal `youtube` e uma mensagem de entrada no histórico — o mesmo desenho de mensagem direta que o atendente já usa no Inbox. Reler o mesmo vídeo não duplica conversa nem mensagem.

As travas do desenho social vêm gravadas na própria conversa: a **IA nasce desligada** (`bot_silenced_until = 'infinity'`), como em atendimento humano, e a regra de **publicação pública fica com gerente para cima** — atendente, observador e operador de IA não publicam em nome da empresa em público. O compositor de mensagem direta reconhece a conversa de comentário e explica o motivo em vez de tentar enviar.

Para a leitura ter onde acontecer, conectar uma conta do YouTube em **Redes sociais** cria o canal com a **identidade do canal** (`youtube_channel_id`, vindo do id da conta na plataforma) gravada na própria sessão — antes, ninguém gravava essa chave e toda sessão real era recusada. O canal do YouTube nasce como canal de **comentário**: não assina webhook, não recebe mensagem direta e não aparece como destino de mensagem no seletor de canal do agente. Sessão de YouTube criada antes desta versão é consertada ao reconectar a conta; enquanto não for, a leitura recusa dizendo que o id do canal não está gravado e que é preciso reconectar em Redes sociais.

O comentário lido também ganha marca e cor próprias na Inbox (logo do YouTube no cabeçalho e na lista) e a Inbox aceita `youtube` em `conversations.channel` (migration 9733). A leitura é **sob demanda** e usa a chave da API do YouTube (`YOUTUBE_API_KEY`); sem a chave, a chamada não sai e a frase diz o que configurar, em vez de um erro genérico do Google.

Continuam fora desta fatia: publicar a resposta em público (o transporte da ação), avisar quando chega comentário novo por webhook ou polling, e conectar o canal por OAuth. Contribuição de @webtecnica (#5756).
