---
impacto: nada_mudou
secao: corrigido
titulo: Pedido LGPD encerrado não vence nem entra no filtro de SLA da organização
---

Na tela LGPD › Solicitações da organização, um pedido já encerrado (concluído, falhou ou recusado) deixava o prazo continuar correndo: aparecia com o selo "Vencido" (ou "Crítico"/"Alerta") e era devolvido pelo filtro de SLA. Agora pedido encerrado não tem prazo correndo: a lista devolve `sla_bucket` "ok" para ele, o filtro de SLA (em qualquer balde) não inclui pedidos encerrados na página, no total nem no `has_more`, e as colunas SLA e Vence da tabela mostram "—" em vez do selo e da contagem do prazo. Um pedido aberto continua classificado e filtrado como antes.

Nada a fazer na atualização.
