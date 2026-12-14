---
impacto: nada_mudou
secao: corrigido
titulo: A janela de pausa agendada não toma mais posse da pausa feita à mão no meio da rodada
---

A janela de pausa agendada decidia quais canais pausar e religar sobre uma leitura feita no começo da rodada, e gravava sem conferir de novo. Se alguém pausava um canal à mão nesse intervalo, a agenda assumia aquela pausa como dela — e, no fim da janela, religava o canal que a pessoa tinha desligado sem prazo.

Agora a escrita da agenda confere o estado do canal no momento de gravar. Se ele mudou desde a leitura, a agenda desiste daquele canal: a pausa manual continua valendo, e o fim da janela não a desfaz. Essa desistência não conta como falha nem abre aviso, porque a agenda não fez nada errado — só chegou depois. A pausa manual segue como sempre, sem condição.

Contribuição de @webtecnica (#6152), a partir do relato de @angelusbr (#6121).
