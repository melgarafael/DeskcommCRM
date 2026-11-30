---
impacto: nada_mudou
secao: corrigido
titulo: A importação de planilha com mais de ~450 telefones deixa de falhar na prévia
---

Importar uma planilha grande de empresas e pessoas falhava logo na prévia, antes de gravar qualquer coisa: com mais de uns 450 telefones, a conferência dos números extras já cadastrados fazia uma consulta só, longa demais para o servidor, e a tela mostrava "URI too long" ou "431 Request Header Fields Too Large". Agora essa conferência é feita em lotes de 100, do mesmo jeito que as demais buscas por lista do sistema, e uma planilha de 2.000 linhas passa pela prévia. Nada a fazer na atualização.
