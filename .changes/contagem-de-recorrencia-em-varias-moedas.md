---
impacto: nada_mudou
secao: corrigido
titulo: A contagem de negócios com recorrência na API inclui todas as moedas do período
---

Quem lê as métricas de metas ou do funil pela API recebia, em `recorrente_mensal.negocios`, só os negócios da primeira moeda quando o período tinha vendas em mais de uma. Agora o campo conta os negócios com recorrência de todas as moedas. Os valores continuam separados por moeda, e a tela Desempenho não muda: ela já mostrava a contagem certa em cada moeda.

Contribuição de @davidcelekli.
