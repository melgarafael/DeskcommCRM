---
impacto: nada_mudou
secao: corrigido
titulo: O histórico do negócio (timeline do card) só recebe linha — ninguém mais esvazia a tabela
---

O dump concedia `TRUNCATE` a `anon` e a `authenticated` em `crm_lead_activities`, e o default ACL do Supabase dá o mesmo a `service_role` (e a qualquer papel que o operador crie com DML em `public`). `TRUNCATE` esvazia a tabela inteira, sem passar por RLS nem por policy: era a mesma brecha que a migration 0258 fechou em `api_audit_log`.

Nem a instalação nem quem atualiza percebe: nenhum caminho do produto faz `TRUNCATE` nesta tabela (a escrita é só-inclusão, e o único apagamento legítimo é a cascata de LGPD, `security definer` do dono), e o banco antigo é alcançado pela migration idempotente e auto-curativa — todo papel que ainda tem o grant direto, exceto o dono, o perde; `SELECT`, `INSERT` e `UPDATE` continuam valendo.
