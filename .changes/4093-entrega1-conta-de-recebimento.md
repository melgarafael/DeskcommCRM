---
impacto: nada_mudou
secao: alterado
titulo: O Link de pagamento na conversa ganha o contrato da conta de recebimento e o portão por empresa
---

A tabela `organization_payment_gateways` nasce no banco com a conta de recebimento própria de cada empresa: no máximo uma conta ativa por empresa, a anterior é desativada e não apagada, a credencial e o segredo do aviso ficam cifrados em AES-256-GCM e a sessão não lê essas colunas — a tela usa a projeção sem segredo em `organization_payment_gateways_safe`.

O módulo `link_de_pagamento` passa a aceitar exceção por empresa (`MODULOS_POR_EMPRESA`), com a instalação sempre como teto. As rotas que leem o portão passam a organização: o aviso com o localizador da conta responde 200 sem efeito quando o módulo está desligado para aquela empresa, e o registro na conversa consulta o módulo pela empresa da conversa.

A conexão ganha `webhook_locator`, o localizador não secreto e único no banco inteiro que acha a conta no aviso, além de `unique (organization_id, id)` para a FK composta da próxima fatia e da FK de `created_by` em `auth.users`.

Nada fala com o gateway ainda: o serviço, a tela e o adaptador Asaas chegam nas próximas fatias da Entrega 1.
