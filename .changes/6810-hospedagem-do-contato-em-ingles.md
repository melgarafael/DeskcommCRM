---
impacto: nada_mudou
secao: corrigido
titulo: Inbox › bloco Hospedagem passa a exibir em inglês as reservas do contato
---

Com o idioma da tela em inglês, o bloco **Hospedagem** do painel do contato no Inbox deixa de cair no português: o título, as reservas do contato, o link e os avisos de lista vazia e de erro agora têm linha no catálogo em inglês.

As 7 chaves novas em `lib/i18n/traducoes/en.json` são: `"Hospedagem"`, `"Não consegui ler as reservas."`, `"Nenhuma reserva deste contato."`, `"hotel"`, `"quarto {quarto}"`, `"{chegada} a {saida}"` e `"Ver no painel"`. O `.tsx` não mudou: as frases já passavam por `t()`.

Crédito: @webtecnica.
