---
impacto: capacidade_nova
secao: adicionado
titulo: O formulário do site pode registrar a resposta do contato sobre ser contatado
---

Quem capta lead pelo formulário do próprio site pela entrada automática genérica passa a poder registrar, na ficha do contato, a resposta da pessoa sobre receber contato. Na configuração da fonte, o mapa de campos (`field_map`) aceita a lista `consent` com o nome do campo do formulário que traz a resposta, do mesmo jeito que já declara os campos de nome, telefone e e-mail.

A régua é a mesma para esse formulário e para o formato Respondi. Um "não" (`false`, `não`, `0`, `off`, entre as respostas reconhecidas) grava a recusa de marketing, venha de qualquer fonte. Um "sim" (`true`, `sim`, `aceito`, `1`, `on`, entre outras) grava a autorização só quando a fonte tem chave de assinatura configurada, a mesma exigência que já vale para o formulário autorizar o atendimento por IA. Formulário que posta direto do navegador não assina, e nele o "sim" continua só nos campos do negócio (no Respondi, em `consent_marketing_status`). No contato que já existia, só a parte de marketing muda: no Respondi, as respostas sobre comunicação transacional (`transactional`) e perfilamento (`profiling`) que o contato já tinha passam a ser mantidas. E um "sim" não desfaz uma recusa de marketing registrada antes. Campo ausente ou fonte sem `field_map.consent` não gravam nada.

A mesma exigência vale para o envio no formato Respondi autorizar o atendimento por IA: só de fonte com chave de assinatura configurada, e nunca para quem recusou o atendimento automatizado. Fonte Respondi sem assinatura continua criando o negócio e gravando as respostas, mas o contato não fica autorizado para a IA por esse envio.

A mudança de consentimento feita por um envio de formulário passa a ficar na auditoria (`lgpd.consent_changed`), e a recusa vinda da entrada genérica aparece na linha do tempo do negócio, como a do Respondi.
