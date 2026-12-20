---
impacto: nada_mudou
secao: corrigido
titulo: Turno sem resposta e caso recusado pela fronteira obsoleta ainda por avisar a equipe
---

Quando o turno e a correção automática gastavam todos os passos sem enviar mensagem ao cliente, a abertura do caso para a equipe podia ser recusada pela fronteira de serviço obsoleta (`service_boundary_stale`). Agora o motor repete essa abertura uma vez e, se a repetição também falhar, grava o aviso na Central, para que a conversa não fique sem resposta e a equipe não fique sem aviso.
