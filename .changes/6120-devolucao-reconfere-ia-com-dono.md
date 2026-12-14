---
impacto: nada_mudou
secao: corrigido
titulo: A devolução por prazo reconfere o modo "IA com o dono" antes de soltar o dono
---

A varredura de devolução por prazo lê a página de conversas no começo da rodada e decide com aquela cópia. Ligar o modo "IA com o dono" grava só `metadata` e `bot_silenced_until`, sem mexer no dono, no status nem nos três relógios que a devolução conferia — então uma conversa que ganhava o modo entre a leitura e a devolução saía do dono do mesmo jeito, que é justamente o que o modo existe para impedir.

Agora a devolução confere o modo sob o lock da linha, na mesma transação que solta o dono e devolve o comando ao agente: com dono e `metadata.ai_com_dono` valendo `true`, a conversa fica com a pessoa. A conferência é por conversa, dentro do lote. Sem dono o modo continua inerte, e a conversa é devolvida como antes — só o booleano `true` liga, como no resto da régua.

Contribuição de @webtecnica (#6120), a partir do relato de @angelusbr.
