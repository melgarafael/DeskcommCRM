---
impacto: nada_mudou
secao: corrigido
titulo: Negócios sem contato vinculado continuam aparecendo em crm_list_leads e crm_count_leads quando há contatos pessoais na organização
---

Quando a organização possuía ao menos um contato marcado como pessoal, `listLeadsHandler` e `countLeadsHandler` filtravam com `contact_id NOT IN (...)`. Em SQL, `NULL NOT IN (...)` avalia para `NULL`, o que fazia todos os negócios criados sem contato vinculado (`contact_id IS NULL`) sumirem da listagem e da contagem. O filtro agora usa `contact_id.is.null,contact_id.not.in.(...)`, mantendo os negócios sem contato e excluindo apenas os de contatos pessoais.
