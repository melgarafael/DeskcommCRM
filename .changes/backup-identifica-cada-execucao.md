---
impacto: nada_mudou
secao: corrigido
titulo: Backups com o mesmo horário preservam os arquivos de cada execução
---

Se duas execuções do backup usavam o mesmo horário no nome do arquivo, a segunda podia sobrescrever o dump anterior e deixar as sessões antigas associadas ao dump novo. Agora o kit acrescenta um sufixo quando já existe um arquivo com aquele horário, mantendo cada conjunto de arquivos separado.
