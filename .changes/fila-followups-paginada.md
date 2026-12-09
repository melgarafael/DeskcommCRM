---
impacto: capacidade_nova
secao: alterado
titulo: Fila de follow-ups com páginas numeradas, ordenação e filtro "Em andamento"
---

A aba **IA › Follow-ups › Fila** acumulava linhas com "Carregar mais", e a página
crescia sem fim. Agora a lista mostra 20 itens por página (ou 50 ou 100), com
"Mostrando 21–40 de 347" e navegação numerada no rodapé.

As colunas **Fluxo / Promessa**, **Próximo disparo** e **Status** ordenam ao
clique, e a ordem vale para a fila inteira, não só para a página visível. No
celular, a ordem fica num seletor acima da lista. Acima de 20 mil itens por
fonte, a ordem por fluxo ou por status cobre o recorte mais próximo de disparar
e a tela avisa — o total continua sendo o da fila inteira.

A fila abre em **Em andamento**: o que ainda vai disparar, promessas agendadas
incluídas. Cancelados e concluídos continuam a um clique, em "Todos os status".

A API `GET /api/v1/ai/followups/queue` ganhou o modo página (`page`, `order_by`,
`order_dir`, com `meta.total` e `meta.total_pages`) e o status `live`. Sem
`page`, a paginação por cursor continua igual.

Crédito: @rrfj10.
