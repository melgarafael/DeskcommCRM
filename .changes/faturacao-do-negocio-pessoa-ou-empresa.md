---
impacto: capacidade_nova
secao: adicionado
titulo: Negócio com «Faturar a: pessoa ou empresa», NIF/NIPC e morada fiscal separada da entrega
---

O negócio passa a ter a escolha **Faturar a: o próprio contato ou uma empresa**.
Quando a compra é em nome de uma empresa, a ficha do negócio guarda a firma, o
NIF/NIPC e a morada fiscal — com a opção de a morada de faturação ser a mesma da
entrega ou uma morada separada.

Em organizações de Portugal o NIF/NIPC é validado pelo perfil do país (a mesma
régua do contato): um número inválido é recusado com mensagem clara, e o campo
aparece como **NIF/NIPC**, nunca «CNPJ». No Brasil o comportamento de hoje
continua o mesmo, e o rótulo segue o perfil do país. Os dados fiscais da empresa
ficam nas colunas `billing_*` de `crm_leads` (migration 9752), editáveis no
dossiê do negócio e no diálogo de edição do quadro, e lidos de volta pela API.

Esta é a fatia 1 da issue #6420: o perfil do país no módulo Empresas e a ficha
cruzada pessoa ↔ empresa ficam para a fatia seguinte.
