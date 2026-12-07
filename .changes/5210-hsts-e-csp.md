---
impacto: exige_acao
secao: alterado
titulo: HSTS passa a valer para os subdomínios e o painel publica uma CSP de observação
---

O painel e a janela do chat passam a responder `Strict-Transport-Security: max-age=31536000; includeSubDomains` em toda resposta HTML — antes o `includeSubDomains` ficava de fora e o navegador só exigia HTTPS para o host exato do CRM. A política de segurança de conteúdo que já viajava em modo de bloqueio ganhou `object-src 'none'`: nenhuma tela do produto embute `<object>`/`<embed>`, então a diretiva fecha um caminho de injeção sem risco de tela em branco, e `frame-ancestors 'none'`, `base-uri 'self'` e `form-action 'self'` continuam como estavam.

Junto vai uma segunda política, em `Content-Security-Policy-Report-Only`, que **não bloqueia nada**: ela descreve o alvo para `script-src`, `style-src`, `connect-src` e `img-src` (`'self'` e só o que é dado local) e registra no console do navegador cada recurso que ficaria de fora. É o instrumento de medição do endurecimento: com as violações em mãos dá para decidir, com prova, quais origens e quais scripts inline precisam entrar — ou se o caminho é ir a nonce. Nada de `script-src` em modo de bloqueio nesta versão.

Se a instalação estiver numa versão anterior à 1.115.0, ela ainda não manda HSTS nenhum: atualize antes de conferir o cabeçalho. Depois do deploy, `curl -sI https://SEU-DOMINIO/login | grep -iE 'strict-transport|content-security'` mostra as três linhas. Se o cabeçalho não aparecer com a versão certa, alguma regra da borda (Cloudflare, Traefik, proxy do cliente) está removendo — o app não tem como impedir isso.

## Requer atenção

`includeSubDomains` obriga o navegador a usar HTTPS em **todos** os subdomínios do host que serve o CRM, e o navegador não volta atrás enquanto o `max-age` valer. Se o CRM estiver no domínio raiz (`exemplo.com`), confira que cada subdomínio (`app.exemplo.com`, `intranet.exemplo.com`, o que existir) já responde em HTTPS com certificado válido ANTES de atualizar; um subdomínio que só fale HTTP fica inacessível para quem já visitou o CRM. Se o CRM estiver em `crm.exemplo.com`, o alcance é só `*.crm.exemplo.com`.

Contribuição de @webtecnica (#5210).
