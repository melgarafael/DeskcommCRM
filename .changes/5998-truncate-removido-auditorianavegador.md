---
impacto: capacidade_nova
secao: corrigido
titulo: User-Agent longo não mais desborda a card no detalhe da auditoria
---
No detalhe da auditoria, o campo Navegador removeu `truncate`. Com `break-all` o agente UA longo agora quebra linha dentro do card ao invés de widening the grid column em telas de 375px. O `title` attribute ainda mostra o valor completo ao passar o mouse.