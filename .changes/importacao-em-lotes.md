---
impacto: capacidade_nova
secao: adicionado
titulo: Importar contatos e leads de planilha sem limite de 500 linhas
---

As telas **Contatos › Importar** e **Funil › Importar planilha** aceitavam até 500
linhas por arquivo, e uma lista maior tinha de ser dividida à mão no Excel. Agora
a própria tela divide a planilha em lotes de 500 linhas e os envia um depois do
outro, com barra de progresso e um resumo somado no fim. Os erros aparecem com o
número da linha na planilha original, e a lista completa pode ser baixada em CSV.
O limite do arquivo é 50 MB.

Se um lote falhar no meio (rede, servidor), os anteriores já ficaram gravados e a
tela mostra em que linha parou. Em contatos, é possível continuar após conferir
o resultado; os totais podem ser imprecisos se a resposta de um lote se perdeu.
Em leads, após uma falha, confira o funil e importe somente os negócios que
faltam. Após uma parada solicitada, é possível continuar no mesmo funil.

O servidor não mudou: cada requisição continua limitada a 500 linhas.
