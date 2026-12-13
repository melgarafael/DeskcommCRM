---
impacto: nada_mudou
secao: corrigido
titulo: O mês de gasto de IA vira no fuso da empresa, e o contador do orçamento reinicia todo mês
---

O teto de gasto de IA comparava o gasto do mês com um mês que virava em UTC: no Brasil, o mês começava às 21h do último dia. O gasto feito entre 21h e meia-noite entrava no mês seguinte — e o teto era liberado três horas antes do tempo. O mesmo corte em UTC estava no aviso de limiar, no aviso de 80% do plano e no card de orçamento, que podia exibir "gastos de dezembro" ao lado do gasto de novembro.

O corte do mês passa a ser o dia civil no fuso declarado da organização, com o padrão do produto (`America/Sao_Paulo`) quando ela não tem fuso — a mesma regra que o faturamento e a agenda já usam. Banco e tela consultam uma única função (`fn_mes_de_custo`): nenhum lugar recalcula "dia 1º em UTC" por conta própria, e a tela mostra o mesmo mês que o número ao lado mede.

O contador `ai_budgets.current_month_consumed_cents`, que era somado para sempre desde a instalação (e por isso podia carregar meses de gasto contra um teto mensal), passa a guardar o período: a primeira chamada de um mês novo reinicia o valor, e uma chamada de mês passado — backfill ou atrasada — não entra na conta. Os recomputos de instalação e de atualização atribuem o gasto do mês de forma idempotente, contando cada linha uma vez.

Contribuição de @webtecnica (#5021).
