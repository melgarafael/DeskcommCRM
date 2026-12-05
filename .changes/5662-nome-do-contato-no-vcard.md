---
impacto: nada_mudou
secao: corrigido
titulo: O nome do contato chega inteiro à agenda do celular ao exportar a lista em vCard
---

Nomes com `;` ou `,` — como `Silva; Filhos` e `Loja, Ltda.` — deixavam de chegar inteiros ao Apple Contacts: o primeiro virava `Silva` e o segundo era reordenado para `Ltda. Loja`. O arquivo `.vcf` agora grava o nome também no campo estruturado `N`, que o formato 3.0 exige, e escapa `;` e `,` tanto nele quanto em `FN`, como o padrão manda. O cartão de contato enviado pela conversa também passa a levar o `N`, e o nome chega inteiro do mesmo jeito. Nada muda para quem exporta em CSV nem para quem lê o cartão dentro do próprio CRM, que desfaz o escape na leitura. Nenhuma ação é necessária na atualização.

Crédito: @webtecnica.
