---
impacto: nada_mudou
secao: corrigido
titulo: A planilha de preços preserva custo, marca e categoria quando as colunas não vêm no arquivo
---

Em **CRM › Produtos**, reimportar uma lista com código, nome e preço apagava o custo, a marca e a categoria dos produtos já cadastrados. Agora cada um desses campos só muda se a planilha trouxer a coluna correspondente. Uma célula vazia nessa coluna continua limpando o valor, e um custo igual a zero continua valendo.
