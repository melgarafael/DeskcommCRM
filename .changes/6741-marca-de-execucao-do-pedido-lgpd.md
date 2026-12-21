---
impacto: nada_mudou
secao: corrigido
titulo: A recusa de pedido LGPD alcança o store/redact retido pela trava da reinstalação recente
---

Um pedido `store/redact` da Nuvemshop parado em revisão pela trava de reinstalação recente não podia ser recusado: a trava já soma uma tentativa no claim, e a regra de recusa só aceitava pedido `received` sem nenhuma passada. Agora o worker grava a marca de execução (`execucao_iniciada_em`) depois de passar pela trava e antes do primeiro efeito colateral, e a recusa aceita esse `pending_review` quando a coluna está nula e o pedido não tem aprovação manual. O pedido que parou na trava sem executar nada pode ser recusado, com o mesmo motivo e aviso ao titular de antes; o que já executou uma passada continua não recusável (409), inclusive se um retry posterior cair na trava e sobrescrever o motivo. A verificação é feita no próprio update da recusa, e os pedidos anteriores à coluna foram marcados de forma conservadora como executados. Nada a fazer na atualização; a coluna é adicionada pela migration 9782.
