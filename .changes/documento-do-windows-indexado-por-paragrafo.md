---
impacto: nada_mudou
secao: corrigido
titulo: Documento de conhecimento salvo no Windows agora é dividido por parágrafo e não trava o embedding
---

Um arquivo `.md` ou `.txt` salvo no Windows (com quebra de linha CRLF, a do Bloco de Notas) era lido como um parágrafo só. O agente recebia trechos cortados em qualquer ponto final, sem respeitar as seções do documento. Quando uma parte longa não tinha ponto final, como uma lista separada por ponto e vírgula, saía um trecho de dezenas de milhares de caracteres, e o envio falhava com "embedding falhou no lote …: maximum input length is 8192 tokens". Agora o documento é dividido nos parágrafos como o mesmo arquivo salvo em outro sistema. Nenhum trecho passa mais do tamanho configurado. Para corrigir um documento já enviado, envie o arquivo de novo. Nenhuma ação é necessária na atualização.

Contribuição de @lgdrews.
