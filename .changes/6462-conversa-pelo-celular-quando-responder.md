---
impacto: capacidade_nova
secao: adicionado
titulo: Conexão pode adiar o negócio da conversa iniciada pelo celular até o contato responder
---

Em **Conexões**, cada número do WhatsApp ganhou a opção **Conversa iniciada pelo celular**. Em `Na hora (como hoje)` — o padrão de toda instalação existente — a primeira fala do operador pelo celular continua abrindo o card na hora, como desde a #2448. Em `Só quando o contato responder`, essa fala não cria o card: a conversa e o contato nascem, ficam no Inbox de quem escreveu, e o card nasce na primeira resposta do contato, pela etapa de entrada e com a origem `whatsapp_operador` dizendo que a conversa começou pelo operador.

A opção vale só para esta porta. A conversa recebida (anúncio, orgânico) não muda por nenhum dos valores, e o interruptor **Conversas novas criam negócio no funil** continua valendo por cima: desligado, nenhuma porta cria card. Nenhuma ação necessária na VPS.

Pedido da comunidade (#6462).
