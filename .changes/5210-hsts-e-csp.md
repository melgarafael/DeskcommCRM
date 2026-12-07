---
impacto: nada_mudou
secao: alterado
titulo: O painel fecha <object>/<embed> e publica uma CSP de observação
---

A política de segurança de conteúdo que já viajava em modo de bloqueio ganhou `object-src 'none'`: nenhuma tela do produto embute `<object>`/`<embed>`, então a diretiva fecha um caminho de injeção sem risco de tela em branco, e `frame-ancestors 'none'`, `base-uri 'self'` e `form-action 'self'` continuam como estavam.

Junto vai uma segunda política, em `Content-Security-Policy-Report-Only`, que **não bloqueia nada**: ela descreve o alvo para `script-src`, `style-src`, `connect-src` e `img-src` (`'self'` e só o que é dado local) e registra no console do navegador cada recurso que ficaria de fora. É o instrumento de medição do endurecimento: com as violações em mãos dá para decidir, com prova, quais origens e quais scripts inline precisam entrar — ou se o caminho é ir a nonce. Nada de `script-src` em modo de bloqueio nesta versão, e nada sai para a rede: a política não tem `report-uri`. A janela do chat (`/chat/...`) não recebe a política de observação.

O HSTS continua sem `includeSubDomains`: o domínio é do cliente e pode ser o domínio raiz, e o app não sabe se os subdomínios dele têm HTTPS. Quem quiser a diretiva liga na borda (o Cloudflare tem a opção).

Contribuição de @webtecnica (#5210).
