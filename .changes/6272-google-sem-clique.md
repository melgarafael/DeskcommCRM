---
impacto: nada_mudou
secao: corrigido
titulo: Venda do Google Ads sem identificador de clique é atribuída pelo telefone
---

O lead que veio de anúncio do Google sem `gclid`, `gbraid` ou `wbraid` — porque o navegador apagou o identificador de clique — passa a ser atribuído ao Google Ads pelos demais parâmetros do sufixo da campanha: `google_campaign_id`, `google_adgroup_id`, `google_ad_id` ou o par `utm_source=google` + `utm_medium=cpc`. A venda é enviada à Data Manager API só com o telefone em hash e o negócio entra em **Análise › Google Ads**. Sem telefone válido ou sem **Enviar telefone em hash** ligado, o envio é pulado com o motivo `google_sem_clique_sem_telefone` no Histórico. Quem tem `gclid` e quem não tem sinal explícito do Google continua exatamente como antes.
