# Chat no site: proteção opcional contra robô

Janela `/chat/<chave>` num Chromium dirigido por Playwright (380×600), com o HTML e a CSP reais
(`montarJanela`), o `public/webchat-janela.js` real e as rotas `sessao` e `mensagens` reais. O banco,
a contagem do limite e a ingestão eram simulados. O desafio e o `siteverify` são os da Cloudflare,
com as chaves públicas de teste dela. Essas chaves não devolvem `action`, então a prova a completou.

1. Tudo desligado (de fábrica): a mensagem sai e o navegador não faz nenhum pedido à Cloudflare.
   `evidence/chat-do-site-contra-robo/1-desligada.png`
2. Turnstile ligado: nenhum pedido à Cloudflare antes do aceite nem até a primeira mensagem; ao
   enviar, o desafio aparece e nada é ingerido. `evidence/chat-do-site-contra-robo/2-desafio.png`
3. Desafio resolvido: a mesma mensagem sai sozinha, e a seguinte não pede outro desafio.
   `evidence/chat-do-site-contra-robo/3-verificado.png`
4. A Cloudflare recusa: a mensagem fica como não enviada e nada é ingerido.
   `evidence/chat-do-site-contra-robo/4-recusado.png`
5. Só `WEBCHAT_LIMITES_DIARIOS=true`, sem Cloudflare, com teto 1: a segunda mensagem é recusada.
   `evidence/chat-do-site-contra-robo/5-teto-do-dia.png`
