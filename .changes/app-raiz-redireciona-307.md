---
impacto: nada_mudou
secao: corrigido
titulo: Entrar no sistema carrega a tela inicial de uma vez, sem abrir uma página intermediária
---

Ao entrar (ou abrir o endereço `/app`), o sistema respondia com uma página intermediária e só depois mandava o navegador para a tela inicial (o Inbox, ou a que a empresa escolheu). O navegador carregava duas páginas seguidas e cancelava o que a primeira tinha começado a buscar. Agora o servidor manda direto para a tela inicial, numa resposta só. A conferência do `install.sh` (`curl -sSI https://SEU_DOMINIO/app` responder 307) continua igual. Não há ação para quem opera a VPS.
