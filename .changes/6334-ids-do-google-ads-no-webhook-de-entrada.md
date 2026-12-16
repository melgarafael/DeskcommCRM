---
impacto: nada_mudou
secao: corrigido
titulo: Lead do webhook de entrada com IDs do Google Ads entra em Ganho no Desempenho
---

O lead que chega pelo webhook de entrada com `google_campaign_id`, `google_adgroup_id`, `google_ad_id` e `google_customer_id` passa a guardar esses identificadores em `source_metadata`, como o formulário do site já faz. Com isso, o negócio ganho aparece em Desempenho no Google › Ganhos no CRM na conta e na campanha certas. Identificador fora do formato continua sendo ignorado sem recusar o envio do formulário.
