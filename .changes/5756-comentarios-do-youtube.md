---
impacto: capacidade_nova
secao: adicionado
titulo: O canal do YouTube passa a ler os comentários de um vídeo para o agente responder
---

O canal do YouTube, que já estava no catálogo de Redes sociais pela porta intermediada, ganhou a leitura dos **comentários de um vídeo** — o primeiro tipo de conversa pública do produto, que até aqui só existia como mensagem direta no Instagram, no Facebook e no TikTok. A leitura devolve cada comentário no formato interno de mensagem, com autor, texto, data, id do comentário e id do vídeo, pronta para o agente responder. Comentário de outro vídeo, thread de outra conta e sessão de outra organização são descartados antes de virar conversa; autor sem canal no YouTube (conta apagada) não entra, porque não há a quem responder.

Para a leitura ter onde acontecer, conectar uma conta do YouTube em **Redes sociais** passa a criar o canal com a **identidade do canal** (`youtube_channel_id`, vindo do id da conta na plataforma) gravada na própria sessão — antes, ninguém gravava essa chave e toda sessão real era recusada. O canal do YouTube nasce como canal de **comentário**: não assina webhook, não recebe mensagem direta e não aparece como destino de mensagem no seletor de canal do agente. Sessão de YouTube criada antes desta versão é consertada ao reconectar a conta; enquanto não for, a leitura recusa dizendo que o id do canal não está gravado e que é preciso reconectar em Redes sociais.

Nesta fatia o CRM **só lê**. Publicar a resposta, avisar quando chega comentário novo, gravar o comentário como conversa na Inbox e conectar o canal por OAuth continuam fora. A decisão registrada para a próxima fatia é a do desenho de redes sociais: cada comentário vira uma conversa na Inbox, a IA nasce **desligada** em comentário, e publicar em público fica com gerente para cima. A leitura usa a chave da API do YouTube (`YOUTUBE_API_KEY`) e é sob demanda: sem a chave, a chamada não sai e a frase diz o que configurar, em vez de um erro genérico do Google.

Contribuição de @webtecnica (#5756).
