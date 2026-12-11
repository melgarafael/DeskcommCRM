---
impacto: nada_mudou
secao: corrigido
titulo: A recusa do Push diz o motivo e a falha passageira não desliga mais os alertas
---

O interruptor de Push dizia a verdade sobre a recusa 422 desde o conserto anterior: a inscrição era recusada, o interruptor voltava a desligar e a tela avisava. Faltavam duas coisas, e as duas apareciam para quem usa.

A primeira é o motivo. A tela mostrava **Campos inválidos.** para qualquer recusa — a frase que explica o caso (o serviço de push deste navegador não está entre os que a instalação entrega) ficava guardada num campo que ninguém lia. Agora a rota devolve `push_service_unsupported` com a frase do que aconteceu, e a tela mostra o motivo e oferece **Refazer a inscrição deste aparelho**, que é o que resolve a inscrição antiga de um serviço que a instalação não entrega mais.

A segunda é o contrário do defeito original: qualquer resposta de erro era tratada como recusa do servidor, inclusive a falha passageira. Um 502 do proxy ou o celular sem sinal desligava o interruptor de quem já tinha inscrição válida e continuava recebendo avisos. Agora só o 4xx é recusa: `5xx`, `429`, `408` e a rede fora mostram que o servidor não conseguiu confirmar agora, pedem para tentar de novo e **deixam o interruptor como estava** — a inscrição anterior não é tocada.
