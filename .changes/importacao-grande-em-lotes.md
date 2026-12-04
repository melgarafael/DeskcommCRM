---
impacto: nada_mudou
secao: corrigido
titulo: Importar uma planilha grande de contatos não falha mais com erro do servidor
---

Uma planilha de contatos com 500 linhas fazia a importação inteira falhar com
erro do servidor. Antes de gravar, o sistema confere quais telefones e e-mails
já existem, e mandava a lista inteira numa consulta só. Com centenas de linhas,
o endereço da consulta passava do tamanho que o servidor aceita. Agora a
conferência é feita em partes menores e a planilha entra normalmente. Os
contatos que já existem continuam sendo contados como repetidos.

O mesmo defeito atingia a importação de negócios pela planilha do funil. Quando
a importação era recusada no meio, o sistema deixava de remover o contato que
tinha acabado de criar.
