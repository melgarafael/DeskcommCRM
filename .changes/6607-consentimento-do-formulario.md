---
impacto: exige_acao
secao: adicionado
titulo: O formulário do site pode registrar a resposta do contato sobre ser contatado
---

Quem capta lead pelo formulário do próprio site pela entrada automática genérica passa a poder registrar, na ficha do contato, a resposta da pessoa sobre receber contato. Na configuração da fonte, o mapa de campos (`field_map`) aceita a lista `consent` com o nome do campo do formulário que traz a resposta, do mesmo jeito que já declara os campos de nome, telefone e e-mail.

A régua é a mesma para esse formulário e para o formato Respondi. Um "não" (`false`, `não`, `0`, `off`, entre as respostas reconhecidas) grava a recusa de marketing, venha de qualquer fonte. Um "sim" (`true`, `sim`, `aceito`, `1`, `on`, entre outras) grava a autorização só quando a fonte tem chave de assinatura configurada, a mesma exigência que já vale para o formulário autorizar o atendimento por IA. Formulário que posta direto do navegador não assina, e nele o "sim" continua só nos campos do negócio (no Respondi, em `consent_marketing_status`). No contato que já existia, só a parte de marketing muda: no Respondi, as respostas sobre comunicação transacional (`transactional`) e perfilamento (`profiling`) que o contato já tinha passam a ser mantidas. E um "sim" não desfaz uma recusa de marketing registrada antes. Campo ausente ou fonte sem `field_map.consent` não gravam nada.

A mesma exigência vale para o envio no formato Respondi autorizar o atendimento por IA: só de fonte com chave de assinatura configurada, e nunca para quem recusou o atendimento automatizado.

A mudança de consentimento feita por um envio de formulário passa a ficar na auditoria (`lgpd.consent_changed`), e a recusa vinda da entrada genérica aparece na linha do tempo do negócio, como a do Respondi.

## Requer atenção

Isto é para quem recebe formulários do Respondi numa fonte de Webhooks **sem** assinatura (na tela da fonte, a seção "Assinatura (HMAC)" mostra "Desligada"). Até esta versão, o "sim" do formulário gravava a autorização de marketing na ficha e liberava o contato para a IA. Depois do update, isso para: o negócio continua sendo criado com todas as respostas, mas o contato não fica autorizado para a IA nem ganha a autorização de marketing por esse envio.

Não basta ligar a assinatura na fonte. O Respondi só deixa cadastrar o endereço do webhook, sem cabeçalho nem assinatura própria, e uma fonte com assinatura recusa todo envio que chega sem ela. Se você ligar a assinatura e apontar o Respondi direto para cá, os leads deixam de entrar.

O caminho que funciona é pôr um intermediário que assina, como o n8n ou o Make (o Respondi tem guia para os dois na central de ajuda dele):

1. Na tela da fonte, em "Assinatura (HMAC)", clique em "Gerar segredo" e guarde o segredo. Ele só aparece uma vez.
2. No n8n ou no Make, crie um fluxo que recebe o webhook do Respondi e cole o endereço desse fluxo no Respondi, no lugar do endereço desta fonte.
3. No mesmo fluxo, reenvie o corpo que o Respondi mandou, sem mudar nada, por POST para o endereço desta fonte, com `Content-Type: application/json` e o cabeçalho `x-deskcomm-signature`. O valor é o HMAC-SHA256 do corpo exato que vai ser enviado, em hexadecimal, calculado com o segredo do passo 1. Se o corpo for alterado depois da conta, até um espaço, o envio é recusado.
4. Envie uma resposta de teste no Respondi e confira em "Leads recebidos" que ela entrou e que a ficha do contato mostra a autorização.

A opção "Autorizar IA para leads deste formulário" não resolve sozinha. Ela também exige a fonte assinada e, ligada, só autoriza a IA quando o envio traz o campo próprio de aceite do atendimento automatizado, que o Respondi não manda. O contrato dela está em `docs/webhooks/autorizacao-ia-formulario.md`.

Quem não fizer nada continua recebendo os leads do Respondi, mas os contatos novos não são atendidos pela IA nos canais que só atendem contatos autorizados, e a ficha não mostra a autorização de marketing deles. Quem não usa o Respondi, ou já recebe por fonte assinada, não precisa fazer nada.
