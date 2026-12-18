---
impacto: nada_mudou
secao: corrigido
titulo: A recusa do atendimento por IA acompanha o contato ao juntar fichas e vale quando registrada pela API
---

Ao juntar duas fichas de contato, se uma delas recusou o atendimento por IA ou estava em atendimento humano, a ficha que fica passa a ter a recusa e o atendimento humano. A recusa registrada pela API ou pelo MCP ao editar o contato liga o atendimento humano e retira a autorização de IA do contato. A campanha e a prospecção deixam de gravar a autorização de IA para o contato que recusou. E a integração que tenta marcar a concessão para um contato que recusou recebe a resposta com o motivo (409), em vez de um sucesso sem efeito. Não é preciso fazer nada.
