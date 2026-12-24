---
impacto: capacidade_nova
secao: alterado
titulo: Retorno e inscrição em fluxo respondem com o motivo quando o contato bloqueou o atendimento
---

Marcar um retorno ou inscrever num fluxo um contato que bloqueou o atendimento
responde na hora com o motivo, e nada fica marcado nem inscrito.

Se a sua integração lê o campo `motivo` dessas ferramentas, ela passa a ver também
um valor novo: `contato_bloqueado` em `crm_schedule_followup` e `contact_blocked`
em `crm_enroll_followup_flow`. A inscrição por `POST /api/v1/ai/followups/enrollments`
responde 422 com o código `contact_blocked`, e a inscrição em lote lista esse contato
como recusado, com o mesmo motivo.

Você não precisa fazer nada.
