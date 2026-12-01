---
impacto: nada_mudou
secao: corrigido
titulo: A conversa com o estado do menu torto ou vencido volta a ver o menu, em vez de ficar sem ele para sempre
---

O menu de atendimento sem IA guarda o estado da conversa em
`conversations.metadata.menu_de_atendimento`. Quando essa chave existia com um
conteúdo que a leitura descarta — torta, ou com o carimbo de 24 h vencido e a
conversa ainda sem nenhuma saída da empresa —, a leitura dizia "esta conversa
não tem estado" e pedia o menu, mas a gravação que decide quem manda o menu só
casava com a chave ausente. O resultado era silencioso: toda mensagem daquela
conversa era recusada como disputa e o menu nunca saía. A conversa não travava —
seguia para a IA e para o card, como antes do menu existir —, só nunca via o
menu.

Agora a leitura e a gravação concordam sobre o que é "sem estado": a posse
também casa com a chave sem carimbo e com a chave vencida, comparando no banco
o mesmo corte de validade que a leitura aplica. Duas mensagens simultâneas da
mesma conversa continuam mandando um menu só.

Fica de fora o carimbo ilegível (um `atualizado_em` que não é data): o banco não
sabe compará-lo, então a posse continua recusando aquela conversa. É um estado
que só nasce de escrita torta à mão; quem o encontrar precisa corrigir o
`metadata` daquela conversa. Um estado com o carimbo válido e o conteúdo
inválido se resolve sozinho quando a validade vence.

Contribuição de @webtecnica, a partir da issue #5327.
