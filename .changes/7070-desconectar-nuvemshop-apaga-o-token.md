---
impacto: nada_mudou
secao: corrigido
titulo: Desconectar a Nuvemshop apaga o token da loja
---

Ao desconectar a Nuvemshop pela tela, o token de acesso guardado agora é apagado e, antes disso, o sistema tenta remover da loja os webhooks que a conexão registrou. Antes o token continuava guardado depois da desconexão. Se a remoção dos webhooks falhar, a desconexão segue, e reconectar registra os webhooks de novo.

Contribuição de @tadatrolai (#7093, a partir da #7070).
