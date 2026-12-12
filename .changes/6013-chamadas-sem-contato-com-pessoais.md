---
impacto: nada_mudou
secao: corrigido
titulo: Chamadas sem contato vinculado continuam no histórico de voz quando a organização tem contatos pessoais
---

Quando a organização possuía ao menos um contato marcado como pessoal, a lista de chamadas (`GET /api/v1/calls`) e o histórico de voz (`GET /api/v1/voice/calls/history`) filtravam com `contact_id NOT IN (...)`. Em SQL, `NULL NOT IN (...)` avalia para `NULL`, então toda chamada de um número que ainda não virou contato (`contact_id IS NULL`) sumia do histórico a partir do primeiro contato pessoal — e não só a chamada do próprio contato pessoal.

A exclusão do pessoal agora é uma régua única (`lib/contacts/excluir-pessoais.ts`), que preserva as linhas sem contato (`contact_id.is.null OR contact_id.not.in.(...)`) e é usada pelos dois históricos e também pela lista e contagem de negócios. Chamada de contato pessoal continua escondida; chamada de contato normal e de número sem contato continuam aparecendo; organização sem nenhum contato pessoal não muda de comportamento.
