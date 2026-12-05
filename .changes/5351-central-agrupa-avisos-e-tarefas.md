---
impacto: nada_mudou
secao: corrigido
titulo: Central de avisos › a tarefa e a conversa do negócio entram no mesmo item
---

Um negócio parado aparecia na Central em várias linhas: o aviso de etapa, a
tarefa de "lead parado" da automação, a tarefa de follow-up e o alerta de espera
de resposta. O agrupamento por negócio já existia, mas só reconhecia o aviso que
nasce apontando para o negócio (`ref_kind = 'lead'`); a tarefa aponta para a
`crm_tasks` e a conversa aponta para o contato, então continuavam soltas.

Agora a rota da Central resolve o negócio de cada aviso em lote (tarefa →
`crm_tasks.lead_id`, conversa → contato → negócio) e a tela agrupa avisos E
tarefas do mesmo negócio numa linha só, com a contagem de itens e a lista
completa ao expandir. Nada é descartado: cada origem continua com o seu próprio
"Marcar resolvido" e resolver uma não fecha as outras. O que não dá para provar
(tarefa sem negócio, negócio que quem lê não alcança, referência que não é UUID)
fica solto.

Contribuição de @webtecnica, a partir da issue #5351.
