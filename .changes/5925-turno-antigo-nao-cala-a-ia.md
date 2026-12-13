---
impacto: nada_mudou
secao: corrigido
titulo: O turno antigo não cala a IA depois do «Devolver ao automático»
---

Um turno do agente que já estava em andamento continuava autorizado depois de uma pessoa clicar «Devolver ao automático». Ao chamar `request_human_handoff`, ele gravava `force_human = true` e `bot_silenced_until = 'infinity'` por cima da devolução — a IA voltava a ficar muda sem ninguém ter pedido, exatamente o contrário do que a equipe acabou de decidir.

A guarda que todo efeito do turno atravessa passou a considerar a marca que a própria devolução grava (`conversations.metadata.ia_retomada.em`): se ela é posterior ao claim do job, a conversa mudou de mão no meio do turno e os efeitos seguintes são recusados com `service_boundary_stale`, como já acontecia quando uma pessoa clicava «Assumir». Devolução anterior ao claim não muda nada — o turno nasceu depois dela, já com a conversa de volta para a IA.

Os caminhos (a) e (b) da mesma issue já estavam corrigidos na `main` pelos PRs #5950 e #5949.

Contribuição de @webtecnica (#6114), a partir do relato de @angelusbr na #5925.
