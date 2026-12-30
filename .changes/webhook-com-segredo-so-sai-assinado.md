---
impacto: nada_mudou
secao: corrigido
titulo: Webhook de automação com segredo só sai assinado
---

Quando a automação tem um segredo de assinatura e o sistema não consegue abri-lo, nada é enviado. Ele tenta abrir de novo antes de desistir; se não conseguir, a execução aparece como falha na aba Atividade, com o motivo e o botão Reenviar. O botão agora existe também para o webhook escolhido por um passo "a IA decide", e refaz a entrega sem consultar a IA outra vez. Webhook sem segredo configurado continua saindo como antes.
