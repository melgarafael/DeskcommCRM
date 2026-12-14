---
impacto: capacidade_nova
secao: alterado
titulo: Cold Call aceita vários roteiros no mesmo funil e grava qual foi seguido em cada ligação
---

O funil de Cold Call deixa de ter um roteiro só. O gestor cria, renomeia, exclui e escolhe o roteiro padrão no editor (até 20), e o vendedor troca de roteiro no seletor acima da coluna do roteiro, sem sair da sessão. O funil que já existia abre igual: o texto antigo vira o "Roteiro principal", sem reescrever dado nenhum, e o `PATCH /api/v1/cold-call` de sempre continua editando esse mesmo texto.

Cada resultado de ligação passa a gravar `roteiro_id` no histórico do lead, para depois medir a nota por roteiro. Funis de um roteiro só continuam mandando o mesmo corpo de antes, sem o campo.

Nada muda no banco: os roteiros moram em `crm_pipelines.settings.cold_call.roteiros`, e o `PATCH` que antes recriava o `cold_call` inteiro agora preserva as outras chaves do módulo (gravação, motivos de perda e o que vier depois).

Contribuição de @webtecnica (#6027).
