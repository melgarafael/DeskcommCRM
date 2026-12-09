---
impacto: capacidade_nova
secao: adicionado
titulo: O canal do YouTube passa a ler os comentários de um vídeo para o agente responder
---

O canal do YouTube, que já estava no catálogo de Redes sociais pela porta intermediada, ganhou a leitura dos **comentários de um vídeo** — o primeiro tipo de conversa pública do produto, que até aqui só existia como mensagem direta no Instagram, no Facebook e no TikTok. A leitura devolve cada comentário no formato interno de mensagem, com autor, texto, data, id do comentário e id do vídeo, pronta para o agente responder. Comentário de outro vídeo, thread de outra conta e sessão de outra organização são descartados antes de virar conversa; autor sem canal no YouTube (conta apagada) não entra, porque não há a quem responder.

Nesta fatia o CRM **só lê**. Publicar a resposta, avisar quando chega comentário novo e conectar o canal por OAuth continuam fora — a resposta em comentário depende das travas de publicação do agente, que nascem pausadas. A leitura usa a chave da API do YouTube (`YOUTUBE_API_KEY`) e é sob demanda: sem a chave, a chamada não sai e a frase diz o que configurar, em vez de um erro genérico do Google.

Contribuição de @webtecnica (#5756).
