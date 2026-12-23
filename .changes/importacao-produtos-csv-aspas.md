---
impacto: nada_mudou
secao: corrigido
titulo: A importação de produtos recusa planilhas com aspas abertas
---

Uma descrição de produto com aspas sem fechamento podia engolir as próximas linhas do CSV, alterando o catálogo e deixando produtos de fora sem aviso. Agora a importação recusa o arquivo antes de alterar o catálogo e orienta a corrigir as aspas. Descrições com quebras de linha e aspas fechadas continuam válidas.
