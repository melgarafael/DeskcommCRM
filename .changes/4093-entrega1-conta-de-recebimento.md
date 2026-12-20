---
impacto: nada_mudou
secao: alterado
titulo: O Link de pagamento na conversa ganha o contrato da conta de recebimento e o portão por empresa
---

A tabela `organization_payment_gateways` nasce no banco com a conta de recebimento própria de cada empresa: no máximo uma conta ativa por empresa, a anterior é desativada e não apagada, a credencial e o segredo do aviso ficam cifrados em AES-256-GCM e a sessão não lê essas colunas — a tela usa a projeção sem segredo em `organization_payment_gateways_safe`.

O módulo `link_de_pagamento` passa a aceitar exceção por empresa (`MODULOS_POR_EMPRESA`), com a instalação sempre como teto.

Nada muda na tela nem nas rotas: a conversa com o gateway chega nas próximas fatias da Entrega 1.
