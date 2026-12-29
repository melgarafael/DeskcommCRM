---
impacto: nada_mudou
secao: corrigido
titulo: Levar um negócio para outro funil não aparece mais como perda no relatório do dia, e a perda depois de reabrir volta à conta do funil
---

Na Operação do dia e no relatório do dia, a lista de perdidos trazia também o negócio que só tinha sido levado para outro funil. Agora ela não traz mais essas trocas. Se a troca foi registrada pela API com um motivo de perda, como preço, ela continua na lista. E uma perda antiga que ficou gravada com o motivo da troca, porque o negócio foi reaberto e perdido de novo sem um motivo novo, também sai da lista.

No relatório de funil, que a IA conectada e a API consultam, acontecia o contrário: um negócio levado para outro funil, depois reaberto e perdido de verdade ficava fora da conta. Agora essa perda entra.

Por isso, números de períodos passados podem mudar no relatório de funil: a taxa de conversão pode cair um pouco e os perdidos por origem podem subir. Os relatórios do dia já salvos continuam como estão; só mudam se aquele dia for gerado de novo.

O manual que a IA conectada lê também deixou de ensinar uma taxa de fechamento que contava essas trocas como perda.
