---
impacto: nada_mudou
secao: corrigido
titulo: A aba Atividade explica quando o aviso à equipe não sai porque o gatilho não traz um negócio
---

Quando uma automação com a ação "Mensagem para a equipe" dispara num gatilho que não traz um negócio (etiqueta no contato, caso, ou negócio apagado antes da execução), a linha da aba Atividade dizia "Não foi possível concluir a ação. Confira o código técnico nos detalhes.", com o detalhe técnico `internal_error`, como se fosse uma falha do sistema. Agora diz "O evento não trouxe um negócio, então não havia o que resumir para a equipe.", também nos outros idiomas da tela. A conferência automática que exige frase para todo motivo de parada passou a enxergar os motivos que passam por funções auxiliares, que era onde esse ficava escondido. Nada muda para quem opera a instalação. A ideia de contar o argumento da chamada como motivo emitido é de @jay23606 (#6591); a cegueira foi achada na #6579.
