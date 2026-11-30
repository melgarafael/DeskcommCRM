---
impacto: capacidade_nova
secao: adicionado
titulo: Criar tarefa pela API aceita chave de idempotência, e o agente pode apagar tarefa com papel de gerente
---

Quem integra o CRM por token e cria tarefas em `POST /api/v1/tasks` agora pode
mandar o cabeçalho `Idempotency-Key`. Repetir a chamada com a mesma chave
devolve a mesma tarefa em vez de criar outra, o que resolve a pendência em
dobro quando a integração tenta de novo depois de uma falha de rede.

A regra das tarefas passou a morar num lugar só. A tela, o token e o agente
chamam a mesma função para listar, criar, editar e apagar. O isolamento por
organização, a auditoria e o registro na linha do tempo do negócio são os
mesmos nos três caminhos, e o log de auditoria marca qual token agiu.

O agente e as integrações por MCP ganham `crm_delete_task`, para apagar uma
tarefa. Ela exige o mesmo papel que a rota de apagar: um token de integração
precisa ser de gerente. Para encerrar o trabalho sem apagar o registro, o
caminho continua sendo `crm_update_task` com a situação de feita. Os escopos
continuam os de sempre (`mcp:read` e `mcp:write`), e nenhum token já emitido
precisa ser trocado.

Contribuição de @webtecnica, a partir da issue #4516.
