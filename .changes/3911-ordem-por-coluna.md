---
impacto: capacidade_nova
secao: adicionado
titulo: A tabela de campanhas do Meta Ads ordena pelo cabeçalho da coluna
---
Na aba **Anúncios › Meta Ads**, a tabela de campanhas já abria pela campanha mais recente e já tinha o seletor "Ordenar por" com as ordens de data e de status. Faltava o outro caminho de controle que a #3911 pede — o clique no cabeçalho da coluna — e faltavam as ordens por métrica que o seletor não oferecia.

Agora os cabeçalhos **Início**, **Resultado**, **Custo por Resultado** e **Valor Gasto** são botões: o primeiro clique aplica a ordem útil da coluna (o maior gasto, mais resultados, o menor custo, o início mais recente) e o segundo inverte. O `aria-sort` do cabeçalho anuncia a direção, e o seletor acima da tabela mostra a mesma escolha — os dois controles escrevem no mesmo estado e continuam sendo lembrados pelo navegador, então a ordem escolhida sobrevive ao recarregamento.

Duas regras valem em todas as ordens: campanha sem o valor — sem data de início, sem gasto, sem resultado — vai para o **fim da tabela**, nas duas direções, nunca para o topo; e empate preserva a ordem em que as linhas vieram. Nenhuma configuração é necessária.

Contribuição de @webtecnica (#3911).
