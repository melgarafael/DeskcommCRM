---
impacto: nada_mudou
secao: corrigido
titulo: O áudio cuja transcrição fica pronta entre a marca e a leitura não é mais respondido duas vezes — nem perde a resposta
---

Quando o áudio não tinha transcrição a tempo da espera, o turno respondia sem o texto e deixava uma marca para o worker reenfileirar um turno tardio assim que a derivação ficasse `ready` (#5309). A marca nascia no instante do teto, ANTES de o turno ler a mensagem: se a transcrição ficasse pronta nessa janela, o turno respondia COM o texto e a marca continuava aberta — a reação do worker reemitia o mesmo turno e a mesma pergunta era respondida duas vezes, as duas com a transcrição.

Agora a marca nasce do que o turno LEU. Se o corpo composto traz texto (transcrição ou legenda) em vez de só o marcador `[audio]`, o turno anota `texto_usado_em` após o envio ser aceito e a reação não reemite: ela vê a marca usada e para. A régua que cala turno repetido (`ultimaInboundJaRespondida`) também passa a contar a linha do turno original depois dessa anotação, o que silencia um turno tardio que já tenha sido enfileirado.

A ordem do fechamento também mudou: o evento do turno tardio sai ANTES de a marca ser fechada. Na ordem anterior, um `emit_event` que falhasse deixava a marca fechada e nenhum turno enfileirado — o texto chegava e ninguém respondia. O fechamento relê o `metadata` antes de gravar, para não apagar a anotação que o turno tiver escrito no meio-tempo.

A marca passa a valer 24 h: passado o prazo ela não reemite e é fechada registrando o motivo, em vez de ficar aberta para sempre. É decisão declarada deste conserto (a cauda de retry da derivação é de minutos), não um teto novo de espera — o teto de 120 s da espera da derivação continua igual.

Crédito: @webtecnica.
