---
impacto: nada_mudou
secao: corrigido
titulo: O relatório de faturamento usa o mês da empresa quando faltam datas
---

Ao consultar o faturamento pela API sem informar uma ou ambas as datas, o início do mês e o dia de hoje seguem o fuso da empresa. Assim, a virada do mês em outro fuso deixa de esconder vendas do período. Datas inexistentes, como 29 de fevereiro de 2026, geram um aviso de data inválida.

Contribuição de @samirhvbr.
