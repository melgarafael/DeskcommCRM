---
impacto: capacidade_nova
secao: adicionado
titulo: O chat do site ganhou proteção opcional contra robô
---

Um robô podia abrir conversas sem parar no chat do site e consumir o crédito de IA da empresa. Agora quem administra a instalação pode ligar duas proteções, e as duas vêm desligadas: sem configurar nada, o chat continua como era. Com `WEBCHAT_LIMITES_DIARIOS=true`, que não depende de nenhum serviço externo, cada chat tem um teto de mensagens por dia (1.000 de fábrica, ajustável em Conexões › Chat no site), além de limites por visitante e por endereço de internet; quem passa vê um aviso e a mensagem não chega à IA. Antes de ligar, confira que o servidor enxerga o endereço real de cada visitante. Com `TURNSTILE_SITE_KEY` e `TURNSTILE_SECRET_KEY` preenchidas, o chat pede a verificação contra robô da Cloudflare (basta uma conta gratuita: o domínio não precisa estar na Cloudflare); nesse caso, cite a Cloudflare na sua política de privacidade. Crédito: @seax-trophy.
