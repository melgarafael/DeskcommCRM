---
impacto: nada_mudou
secao: corrigido
titulo: Pedido LGPD encerrado deixa de ter risco de prazo no filtro da administração
---

Um pedido LGPD já encerrado (concluído, falhou ou recusado) com prazo no passado deixava de ser tratado como sem risco pela API do admin da plataforma: a rota devolvia `risk_level: "expired"` e o filtro Risco o listava como vencido, misturando encerrados no link "ver vencidos". Agora a rota expõe `risk_level: "ok"` para encerrados, o mesmo contrato de um pedido sem prazo, e nenhum deles entra no resultado filtrado por `risk_level` — nem quando o filtro pede `ok`. Com o filtro, os encerrados saem já na consulta ao banco, para que uma página cheia deles não volte vazia e esconda o pedido aberto que vem depois. Pedidos abertos continuam classificados pelo prazo como antes.
