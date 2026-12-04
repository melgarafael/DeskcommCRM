---
impacto: nada_mudou
secao: alterado
titulo: Inbox no computador mostra lista, conversa e painel com pesos diferentes na tela
---

No computador, as três colunas da Inbox (lista, conversa e painel do contato) nasciam como três
`<div>` iguais: mesmo fundo, mesmo peso, mesma densidade — quem abre a tela não tem para onde olhar.
Agora cada coluna declara o papel que tem no desenho: a lista fica mais densa, a conversa é a
superfície dominante e o painel do contato fica um degrau abaixo, com a conversa ocupando a maior
trilha da grade (pelo menos 1,5× a maior lateral). O botão "Iniciar conversa" deixa de ser uma faixa
de largura toda, e os controles de seleção em lote só aparecem no hover, no foco ou no toque.

No celular nada muda de lugar: a hierarquia só vale a partir do `md`, onde as colunas convivem.

Não exige ação de quem opera: é a aparência da Inbox no computador, sem mudança de dado,
permissão ou configuração.

Refs #5472.
