---
impacto: nada_mudou
secao: corrigido
titulo: O painel de vendas conta a venda registrada uma vez só, mesmo em contas com muitas recompras
---

Um negócio ganho entra no painel pelo próprio valor só quando não tem venda registrada em data nenhuma; quando tem, quem conta é a venda. Para saber quais ganhos tinham venda, o painel fazia uma consulta à parte que trazia **todas** as vendas desses negócios, e o banco devolve no máximo 1.000 linhas por consulta. Numa conta com muitas recompras, as vendas antigas de alguns negócios enchiam essa página, os demais pareciam não ter venda, e o painel somava a venda registrada **e** o valor do negócio: o total vendido e o ticket médio subiam, sem aviso de corte. Agora a mesma leitura dos negócios traz no máximo uma venda por negócio, filtrada pela organização, e a decisão não depende mais do tamanho do histórico. A conversão segue contando todos os ganhos.

Contribuição de @samirhvbr (#6220).
