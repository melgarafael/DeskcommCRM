---
impacto: nada_mudou
secao: corrigido
titulo: O caixa da comanda cai no mesmo dia da organização que a venda
---

Quando a comanda era finalizada num horário em que o fuso da organização e o do servidor estavam em dias diferentes (por exemplo, uma VPS em UTC e uma empresa em Pacific/Auckland), o relatório mostrava a venda num dia e o dinheiro no outro: a venda já usava o dia civil da empresa, mas o caixa que ela gerava nascia no dia do servidor. Agora as entradas automáticas — a comanda finalizada, o estorno e a baixa de parcela de honorários — gravam a data no dia civil da organização no instante do movimento, pela mesma régua do relatório.

A data escolhida à mão nos lançamentos e nas recorrências continua valendo, o padrão da coluna não mudou e os lançamentos antigos não foram reescritos. Nenhuma ação para quem opera a VPS.
