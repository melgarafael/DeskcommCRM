---
impacto: nada_mudou
secao: corrigido
titulo: O instalador single-server avisa quando falta disco antes de baixar as imagens do Supabase
---

O modo single-server baixa cerca de 9 GB de imagens do Supabase. Sem espaço,
a falta só aparecia no meio do download. Agora o instalador mede o disco livre
antes de começar e avisa quando há menos de 40 GB, dizendo quanto a máquina tem.
É só um aviso: a instalação segue.

Contribuição de @webtecnica (#5467).
