---
impacto: nada_mudou
secao: corrigido
titulo: O placeholder do compositor da Inbox cabe numa linha no celular
---

Na linha do compositor a área útil do campo fica em 70px a 320, 125px a 375 e 140px a 390 — e não nos 177px que o corte por largura de janela supunha. Por isso o texto completo «Escreva uma mensagem…» quebrava em duas linhas a 390 em português e espanhol, e o curto «Mensagem…» quebrava a 320. Agora o rótulo é escolhido pela área útil REAL do campo, medida e observada com `ResizeObserver`: com 182px ou mais, o texto completo; de 92px a 181px, «Mensagem…»; abaixo de 92px, o curto cortado com reticências para caber numa linha só. O botão de enviar não muda de tamanho em nenhuma das faixas. Nada a fazer na VPS.
