---
impacto: nada_mudou
secao: corrigido
titulo: Sincronizar um feed grande de catálogo pela tela não estoura mais o tempo da requisição
---

Aplicar pela tela de Produtos um feed com mais de 100 produtos a criar ou atualizar (um catálogo inicial de milhares de itens com foto, por exemplo) estourava o tempo da requisição no navegador ou no proxy. Agora, quando o feed vem por endereço e fica salvo para a sincronização automática, a tela responde na hora com "Sincronização iniciada em segundo plano" e os produtos entram aos poucos; o resultado aparece no resumo da fonte, como na sincronização de 2 em 2 horas. A conta de falhas da fonte só recomeça quando a rodada termina bem. Quem envia a lista de itens ou o conteúdo do feed direto pela API continua recebendo o resultado item a item na própria resposta. As fotos e os produtos passam a ser gravados até 8 de cada vez, em vez de um por um.

Contribuição de @DevZcastle (#5858).
