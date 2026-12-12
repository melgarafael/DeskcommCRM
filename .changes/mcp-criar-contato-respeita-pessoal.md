---
impacto: nada_mudou
secao: corrigido
titulo: Cadastrar contato pelo MCP segue a regra do contato pessoal
---

Quando o contato já existe, a ferramenta `crm_create_contact` responde que ele já existe e devolve a ficha para a integração decidir o próximo passo. Agora ela segue a mesma regra de `crm_get_contact`: se o contato existente está marcado como pessoal, a resposta diz só que ele já existe e está fora da operação, sem devolver a ficha.
