---
impacto: capacidade_nova
secao: adicionado
titulo: Negócio com «Faturar a: pessoa ou empresa», em módulo opcional desligado por padrão
---

O negócio passa a ter a escolha **Faturar a: o próprio contato ou uma empresa**.
Quando a compra é em nome de uma empresa, a ficha do negócio guarda a razão
social, o número fiscal e o endereço fiscal — com a opção de o endereço de
cobrança ser o mesmo da entrega ou um endereço separado.

A faturação do negócio entra como **módulo opcional da instalação**
(`faturacao_do_negocio`), **desligado por padrão** e ligado em Admin › Sistema.
Com o módulo desligado, a seção não aparece no diálogo do negócio nem no
dossiê, e a API recusa um corpo com campos `billing_*` sem gravar (422,
`module_disabled`). Os dados já gravados ficam guardados.

As chaves de tela são em português do Brasil: **Razão social**,
**Endereço fiscal** e **Endereço de cobrança igual ao de entrega**. Em organizações de
Portugal o número fiscal é validado pelo perfil do país (a mesma régua do
contato): um número inválido é recusado com mensagem clara, e o rótulo sai do
perfil (`NIPC` em Portugal, `CNPJ` no Brasil) — o catálogo pt-PT traz as formas
de Portugal (Firma, Morada fiscal, Morada de faturação igual à de entrega,
NIF/NIPC). Os dados fiscais da empresa ficam nas colunas `billing_*` de
`crm_leads` (migration 9807).

A anonimização LGPD do contato (`fn_lgpd_cascade_redact_contact`, migration
9808) passa a apagar também a razão social, o número fiscal e o endereço fiscal
do negócio faturado a uma empresa, nos mesmos negócios alcançados pelo passo 5
(os do `contact_id` e os ligados por `crm_lead_links`), como o passo 6 já faz
com o endereço de cobrança dos pedidos.

Levar o negócio para outro funil, pela tela ou por automação, leva junto os dados
de faturação (migration 9809), também com o módulo desligado.

Esta é a fatia 1 da issue #6420: o perfil do país no módulo Empresas e a ficha
cruzada pessoa ↔ empresa ficam para a fatia seguinte.
