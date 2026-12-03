---
impacto: nada_mudou
secao: corrigido
titulo: Reconectar um número deixa de culpar o WhatsApp quando a falha é ao salvar o estado no CRM
---

Quando o WAHA já aceitava reiniciar a sessão mas o CRM não conseguia gravar o
novo estado em `channel_sessions`, a tela de Conexões mostrava "Falha na
comunicação com o WhatsApp (WAHA): connection_sync_failed" — apontando para o
serviço de WhatsApp, que tinha respondido bem. Agora a mensagem diz que o
WhatsApp respondeu mas o estado da conexão não foi salvo, e mostra o ID da
requisição para procurar no log. O log passa a registrar o código e a mensagem
do banco, com dados pessoais mascarados.

A sessão continua sendo marcada como FAILED quando a gravação falha: essa
decisão de produto fica fora desta correção.

Contribuição de @yunshu0909, a partir da issue #5556.