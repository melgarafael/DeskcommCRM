---
impacto: nada_mudou
secao: corrigido
titulo: Abrir o endereço /app carrega a tela inicial de uma vez, sem página intermediária
---

Quem abria o endereço `/app` (favorito, link, volta do login com Google) recebia primeiro uma página intermediária, e só depois o navegador ia para a tela inicial (o Inbox, ou a que a empresa escolheu): duas páginas carregadas seguidas, e o que a primeira tinha começado a buscar era cancelado. Agora o servidor manda direto para a tela inicial, numa resposta só. A entrada com e-mail e senha já não passava por isso e segue igual. A conferência do `install.sh` (`curl -sSI https://SEU_DOMINIO/app` responder 307) continua igual. Não há ação para quem opera a VPS.
