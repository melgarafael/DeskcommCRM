---
impacto: nada_mudou
secao: corrigido
titulo: A importação de negócios pela API aponta a linha certa quando a planilha tem linha em branco
---

Quem envia a planilha de negócios direto para a API (`/api/v1/leads/import`) recebia os erros com o número de uma linha anterior à que precisava de correção, quando havia linha em branco no começo ou no meio. Agora o número é o mesmo que aparece no arquivo. A tela Funil › Importar planilha já mostrava o número certo, e o que entra no funil não muda.
