---
impacto: nada_mudou
secao: corrigido
titulo: Nota de voz gravada no Chrome do celular deixa de chegar com silêncio no começo
---

Uma nota de voz gravada pelo microfone do Inbox no Chrome do Android chegava ao destinatário com dezenas de segundos de silêncio antes da fala: 2 s falados saíam com 29 s, e uma gravação curta chegou com 6 minutos. O arquivo gravado no computador saía certo.

O `MediaRecorder` do celular entrega o primeiro pedaço do áudio perto do zero e os seguintes depois de um salto no tempo, e a conversão para ogg preenchia esse salto com silêncio. Agora as amostras são renumeradas antes da conversão, então o salto deixa de existir e o arquivo sai com a duração gravada. A garantia de que a nota começa no instante zero, que evita a recusa por `131053` no canal oficial, continua valendo — inclusive para as gravações que começam alguns milissegundos antes do zero. Gravação sem salto nenhum sai igual a antes.

Contribuição de @webtecnica (#5637).
