---
impacto: capacidade_nova
secao: adicionado
titulo: A compra aprovada do Hotmart move o card aberto do comprador no funil, quando o envio chega assinado
---

O aviso de compra do **Hotmart** (webhook 2.0.0) passa a ser lido de verdade pela captação. Antes, ele chegava e era recusado com "Nenhum campo mapeável": nome, telefone e e-mail do comprador vêm dentro de blocos (`data.buyer`), e a captação só olhava as chaves do primeiro nível do corpo.

Agora a captação reconhece o formato do Hotmart pelos caminhos que a própria plataforma declara — `data.buyer.name`, `data.buyer.email`, `data.buyer.checkout_phone` com o DDD em `checkout_phone_code` — e casa o contato por telefone ou e-mail. Comprador de fora do Brasil tem o telefone internacional reconhecido.

**Levar a compra ao card que a conversa já tinha aberto depende de um envio assinado.** Na fonte que tem *Reaproveitar o card aberto do contato* ligada, a compra aprovada atualiza esse card e o leva para a etapa da fonte, e o card mantém o título que a equipe deu a ele. Essa opção só liga com a assinatura da fonte configurada, e a fonte assinada só aceita envio com `x-deskcomm-signature`. O Hotmart não assina: ele manda um token fixo (`X-HOTMART-HOTTOK`). Então o reaproveitamento hoje funciona quando um intermediário que assina (n8n, Zapier ou um relay) fica entre o Hotmart e o DeskcommCRM. **Ligado direto, o Hotmart ainda não usa esse recurso**: a compra aprovada abre um card novo na etapa da fonte, com o nome do comprador. Os outros avisos não mexem em card nenhum: o de um comprador que ainda não tem card aparece em "Leads recebidos" como recusado, com o motivo; o de uma compra que já virou card aparece lá como repetido. Aceitar o token do Hotmart está em #6595.

Só a compra paga (`PURCHASE_APPROVED` e `PURCHASE_COMPLETE`) cria ou move o card. Os outros avisos — carrinho abandonado, boleto gerado, cancelamento, reembolso e chargeback — só atualizam a transação e o status num card que já existe e que a fonte alcança, sem mudar a etapa e sem criar card ou contato. Sem card para atualizar, o aviso aparece em "Leads recebidos" como recusado, com o motivo.

A transação, o status, o produto, a oferta e o preço da compra são gravados no card como campos `hotmart_*`. **Para vê-los no card, cadastre esses campos no funil**: o detalhe do aviso em "Leads recebidos" oferece "Cadastrar como campo do lead" para cada um. Sem o campo cadastrado, o card não os mostra.

O que ficou de fora: o produto não passa a falar com a API do Hotmart, não cria assinatura e não lê o endereço completo do comprador — só o país, para entender o telefone. Nenhuma fonte de webhook que já existia muda de comportamento: os formatos antigos (formulário plano, Elementor, RD Station e Respondi) continuam sendo lidos como antes, e há caso de regressão para cada um.
