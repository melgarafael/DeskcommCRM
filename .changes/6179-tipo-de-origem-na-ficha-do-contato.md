---
impacto: capacidade_nova
secao: adicionado
titulo: A ficha do contato diz de que CANAL veio o primeiro toque
---

A ficha do contato e a dossiê do kanban já mostravam os quatro níveis da origem
(campanha, conjunto, anúncio, palavra-chave) — mas não a pergunta mais básica:
**de que canal** veio o primeiro toque. Numa loja com dois anúncios, cada um
no seu conjunto, o anúncio não passa por URL nenhuma e os níveis ficam vazios
no clique-para-WhatsApp comum, justamente onde o operador mais precisa saber
"isto veio de anúncio pago, de um post orgânico ou de um WhatsApp direto?".

Agora a ficha mostra o **tipo de origem**, sempre um dos quatro (gap G12):

- **Anúncio pago** — o `referral`/`externalAdReply` do clique-para-WhatsApp;
- **Formulário / site** — UTM na URL, ou o anúncio pago capturado na página
  (`ad_click_source: "site"`);
- **Direto** — nenhum sinal de anúncio nem de página: um canal nomeado na
  coluna `contacts.source` (WhatsApp, Instagram, boca a boca);
- **Desconhecida** — nem anúncio, nem página, nem nome de canal: a ficha
  mostra, em vez de fingir.

A regra é agnóstica de provider e mora num lugar só (`lib/leads/origem-do-
contato.ts`): o transporte decide **o que gravar**, e a classificação "que
canal" é uma — o mesmo jsonb que os quatro níveis já liam, sem inventar
nenhum campo novo. Não muda a gravação nem a atribuição que já existia.
