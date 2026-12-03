---
impacto: capacidade_nova
secao: adicionado
titulo: Na cobrança dos seus clientes, o pagamento recebido por Pix ou transferência pode ser registrado à mão e ativa a assinatura até o fim do período pago
---

Quem revende sem provedor conectado (Pix direto, transferência, país onde a Stripe, o Asaas e o Efi Bank não operam) tinha só o **Dar prazo**, que para em 60 dias, não cobre o plano anual e não fica registrado como pagamento. Agora, em **Tenants** › empresa › card **Cobrança**, aparece **Registrar pagamento** com o valor recebido, o dia do pagamento e uma referência opcional. A assinatura fica ativa até o fim do período comprado (um mês ou um ano, conforme o plano), a dívida e os avisos são zerados, e a empresa suspensa por falta de pagamento volta na hora.

Pagar antes do vencimento não perde dia: o período novo começa no vencimento atual. Registrar o mesmo pagamento duas vezes (mesmo dia, valor e referência) não compra um segundo período. Quando o período pago acaba, a régua avisa e suspende como faz com qualquer atraso, com a mesma tolerância. Cada registro guarda quem confirmou e quando, e entra na auditoria como `cobranca.pagamento_registrado`.

Com provedor conectado o botão não aparece: quem confirma o pagamento é o provedor. Contribuição de @webtecnica (#5482, issue #5430).

Nada muda para quem não usa a cobrança, que segue desligada por padrão. A atualização acrescenta cinco colunas à tabela de assinaturas, sem pedir nenhuma ação.
