---
impacto: nada_mudou
secao: corrigido
titulo: Lead da página que veio de anúncio na Audience Network, no Threads ou no Messenger passa a contar como anúncio da Meta
---

Quem monta o link do anúncio com `utm_source={{site_source_name}}` recebe da Meta
um valor por posição: `fb`, `ig`, `an` (Audience Network), `th` (Threads) e `msg`
(Messenger). O CRM só reconhecia os dois primeiros. O lead que chegava pela
página com `an`, `th` ou `msg` ficava sem atribuição, e a etapa ou a venda dele
não era informada à Meta, mesmo tendo vindo de um anúncio pago.

Agora os três valores entram na mesma lista de `meta`, `facebook`, `fb`,
`instagram` e `ig`. A lista continua fechada e de valor exato: `anuncio`,
`threads` ou `facebook_organico` seguem fora, e nada muda para quem veio por
anúncio clique-para-WhatsApp, por formulário ou pelo Google Ads.

Contribuição de @felipebarbosavasconcelos13-coder, a partir da issue #5190.
