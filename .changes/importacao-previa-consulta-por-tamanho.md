---
impacto: nada_mudou
secao: corrigido
titulo: A prévia da importação de empresas e pessoas não falha mais em planilha grande com e-mail comprido
---
Em **Importações**, a prévia confere o arquivo contra a base consultando e-mails, celulares e CNPJs em lotes fixos de 200 valores. Com e-mail de empresa (cerca de 40 caracteres) um lote desses passava de 9 KB de endereço, acima dos 8 KB que o gateway aceita, e a prévia de uma planilha grande caía com "URI too long". Agora cada consulta é montada pelo tamanho, com o mesmo cuidado que a conferência dos telefones extras já tinha: o lote fecha antes de passar do limite e nenhum valor fica sem ser conferido. Nada muda na tela nem no resultado da prévia. Crédito: @xofrd.
