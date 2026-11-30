---
impacto: nada_mudou
secao: alterado
titulo: Regras de acesso do banco leem o usuário uma vez por consulta, não uma vez por linha
---

Vinte regras de acesso do banco (as de negócios, conversas, notas da conversa, modelos de
mensagem, disponibilidade de atendentes, agenda, avisos no navegador e membros da organização)
passaram a identificar o usuário logado **uma vez por consulta**, e não mais em cada linha que o
banco examina. Quem pode ver ou editar o quê continua exatamente igual: só muda quantas vezes a
mesma pergunta é feita. O aviso `auth_rls_initplan` do painel de desempenho do Supabase deixa de
aparecer para essas regras. Nada a fazer na atualização.
