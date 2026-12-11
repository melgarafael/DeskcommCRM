---
impacto: nada_mudou
secao: corrigido
titulo: Mensagem num segundo número do contato é respondida, e turno longo não responde duas vezes
---

Quem fala com a empresa por mais de um número tem uma conversa em cada um. Quando a pessoa escrevia no número 1 e, poucos segundos depois, no número 2, a mensagem do número 2 entrava de carona no turno já aberto do número 1: o evento dela era dado como atendido e o número 2 ficava sem resposta — o turno responde em uma conversa só. Agora a carona vale dentro da conversa: mensagens seguidas no mesmo número continuam virando uma resposta só (o debounce e o teto de 45 s seguem iguais), e um número diferente abre o turno dele.

A segunda correção é do turno que demora mais que o prazo de reserva da fila (10 minutos por padrão). Passado esse prazo, o job era considerado órfão e entregue a uma segunda execução enquanto a primeira ainda rodava — o cliente recebia a primeira parte da resposta de uma execução e a segunda parte de outra. Agora o worker avisa a fila, enquanto trabalha, que continua vivo; e um turno que já entregou resposta não volta para a fila mesmo que o prazo vença. Resposta que não saiu continua sendo refeita: quem não falou nada não perde a mensagem — inclusive quando a mensagem ficou só retida, esperando o canal voltar.

O aviso tem teto: depois de 30 minutos de turno, o worker para de renovar. Um turno travado com o worker de pé não cala mais o contato para sempre: no padrão (prazo de 10 minutos), ele volta para a fila em cerca de 37 minutos.

Crédito: @webtecnica. Medição da mensagem retida: @angelusbr.
