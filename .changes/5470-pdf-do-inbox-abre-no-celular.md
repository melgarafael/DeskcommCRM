---
impacto: nada_mudou
secao: corrigido
titulo: No app instalado no celular, o PDF do cartão do Inbox abre em vez de uma aba com erro
---

No app instalado no Android, tocar no cartão de um documento do Inbox abria uma aba escura com o erro `unauthenticated`, enquanto no computador o mesmo PDF abria. A aba nova do app chega "de fora" e o navegador não leva a sessão para ela; agora essa abertura passa pela mesma página de passagem que as telas já usam, que refaz o pedido dentro do CRM com a sessão de sempre. Nada foi afrouxado: sem sessão o acesso continua barrado, e documento de conversa de outra organização continua negado. O ícone de baixar o documento passa a funcionar no celular pelo mesmo caminho. Conserto de @webtecnica (#5470).
