---
impacto: exige_acao
secao: alterado
titulo: Desmarcar um contato pessoal passa a ser só pela tela
---

Tirar a marca de contato pessoal fica com uma pessoa, pela tela do CRM: quem marcou ou, quando a ficha está sem dono, um gerente ou administrador. Pela API, um token de integração ou de módulo continua podendo marcar um contato como pessoal. Ao tentar desmarcar, recebe 403, agora também na ficha sem dono.

## Requer atenção

Se alguma integração sua desmarca contatos pessoais pela API (`DELETE /api/v1/contacts/{id}/personal`), passe esse passo para um gerente ou administrador, na ficha do contato. Quem não usa isso não precisa fazer nada.
