---
impacto: capacidade_nova
secao: adicionado
titulo: Consultar o status de entrega de uma mensagem pela API
---

Agora dá para perguntar à API se uma mensagem já foi enviada, entregue ou lida,
com `GET /api/v1/messages/{id}`. Funciona com a sessão do navegador ou com um
token `dsk_` que tenha a permissão `mcp:read`, o que permite a uma automação
(como o n8n) conferir a entrega sem abrir o CRM. A resposta traz só os dados de
entrega, nunca o texto, a mídia ou o telefone, e uma mensagem de outra
organização responde "não encontrada".
