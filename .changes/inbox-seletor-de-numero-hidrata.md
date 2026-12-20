---
impacto: nada_mudou
secao: corrigido
titulo: Inbox: o seletor de número não refaz mais a tela ao abrir, em empresa com dois ou mais números
---

Em empresa com dois ou mais números conectados, abrir o Inbox às vezes refazia a tela inteira logo depois de carregar (um "Minified React error #418" no console do navegador). A causa era o seletor "Filtrar por número de WhatsApp": a lista de números já tinha chegado antes de o Inbox terminar de carregar, e o seletor aparecia numa versão da tela diferente da que o servidor tinha enviado. Agora o seletor entra logo depois do carregamento, do mesmo jeito que o contador das abas, e o filtro por número funciona como antes. Não há ação para quem opera a VPS.
