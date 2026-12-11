---
impacto: nada_mudou
secao: corrigido
titulo: Salvar o trunk SIP com a senha em branco preserva a senha atual em vez de responder 500
---

Em Configurações › Trunk SIP, editar um trunk já cadastrado deixando a senha em branco (por exemplo, para desativá-lo ou alterar porta/domínio) enviava um `upsert` sem as quatro colunas cifradas de senha (`password_encrypted`, `password_iv`, `password_tag`, `password_last4`). Como o PostgreSQL valida `NOT NULL` na linha proposta de `INSERT` antes de chegar ao `ON CONFLICT DO UPDATE`, o salvamento falhava com erro 500. Agora a atualização de um trunk existente usa `update` filtrado por `organization_id`, mantendo a senha atual quando o campo fica vazio.
