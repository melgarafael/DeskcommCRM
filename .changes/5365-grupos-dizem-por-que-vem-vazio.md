---
impacto: nada_mudou
secao: corrigido
titulo: Conexões › Grupos: a lista vazia diz POR QUE vem vazia, em vez de culpar o número
---

A aba **Conexões › Grupos** não conclui mais "o número não está em grupo
nenhum" a partir de uma lista vazia. A rota lê `ignore.groups` da sessão no
WAHA e, quando ele está ligado e a lista veio vazia, devolve `meta.causa`
(código `ignore_groups_ligado`) com a mensagem e o passo a passo do conserto.
A tela mostra a causa e o caminho do doc (`docs/grupos-vazio-ignore-groups.md`).

- Lista vazia com o filtro **desligado** ou leitura do WAHA falhando: nada é
  declarado — "Nenhum grupo encontrado", sem causa inventada.
- Lista com grupos: comportamento inalterado; o filtro nem é consultado.
- O CRM continua **sem** mexer em `ignore.groups` sozinho: o conserto é do
  cliente, no WAHA, e está documentado.

O que segue aberto: a lista **aparecer** com o acervo ligado (o ciclo
"primeiro grupo só liga se aparecer") e a prova de que desligar o filtro faz os
grupos aparecerem nesta versão do WAHA — a issue não mediu, e este PR não muda
a sessão de ninguém.
