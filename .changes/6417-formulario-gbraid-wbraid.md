---
impacto: nada_mudou
secao: corrigido
titulo: Formulário de entrada aceita clique de iOS do Google Ads (gbraid e wbraid)
---

O webhook de entrada de formulário passa a reconhecer os identificadores `gbraid` e `wbraid`, que o Google Ads manda nos cliques de iOS sem `gclid`. Antes, só o `gclid` era reconhecido: esses leads entravam sem atribuição ao Google e a venda não voltava para o Google Ads.

Agora o clique de iOS é gravado na atribuição do contato como veio (o `gbraid` diferencia maiúsculas de minúsculas), sem converter o identificador em `gclid`; quando o formulário traz `gclid` e `gbraid`, o `gclid` continua sendo o identificador de envio e o `gbraid` também é guardado. Macro não resolvida (como `{gbraid}`) é recusada.

Nenhuma ação necessária na VPS.
