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
tela mostra em que linha parou, com o botão **Continuar de onde parou**. Na
importação de contatos, a falha de rede é tentada de novo automaticamente, porque
contato repetido é pulado. Na de leads, a tela não tenta de novo sozinha, porque
um negócio repetido seria criado em dobro: ela pede para conferir o funil antes de
continuar.

O servidor não mudou: cada requisição continua limitada a 500 linhas.
