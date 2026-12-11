---
impacto: exige_acao
secao: corrigido
titulo: User-Agent longo não estoura mais o card no detalhe da auditoria
---
No detalhe da auditoria, o campo Navegador deixou de usar `truncate`. Com `break-all`, um User-Agent longo agora quebra linha dentro do card em vez de alargar a coluna do grid em telas de 375 px. O atributo `title` continua mostrando o valor completo ao passar o mouse.
---