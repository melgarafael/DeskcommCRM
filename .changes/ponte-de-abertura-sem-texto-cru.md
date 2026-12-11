---
impacto: nada_mudou
secao: corrigido
titulo: Abrir o CRM pela barra de endereço não mostra mais um instante de HTML cru
---

Quem digitava o endereço do CRM na barra (ou abria por um link de outro site) via, por uma fração de segundo, uma página sem estilo com «Abrindo…» e um link sublinhado «Continuar no …» antes do login ou do app. É a ponte de abertura do `proxy.ts`, que refaz a navegação como same-origin para o cookie de sessão `SameSite=Strict` viajar. A ponte continua igual — mesmo destino, mesmo script, mesmo CSP —, mas o texto e o link agora vivem dentro de `<noscript>`: com JavaScript o instante fica em branco (seguindo o tema claro/escuro do sistema) e a pessoa vai direto para a tela certa; sem JavaScript o fallback continua legível e clicável. Vale para todas as pontes de volta (OAuth, Google, Nuvemshop, cobrança), que usam o mesmo documento.
