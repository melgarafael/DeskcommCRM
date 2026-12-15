---
impacto: nada_mudou
secao: corrigido
titulo: Execuções mostram quando a chamada caiu na reserva da assinatura e por quê
---

Quando a assinatura do ChatGPT recusava a chamada e a chave OpenAI de reserva da organização respondia, a linha de `llm_calls` continuava com a origem da escolha original e sem o motivo da queda — só o provedor mudava, e a aba Execuções e `GET /api/v1/ai/runs` não diziam que a chamada tinha ido para a reserva nem por quê.

Agora a linha de sucesso grava a origem própria `reserva_da_assinatura` e o motivo classificado em `llm_calls.motivo_da_queda` (`limite_de_uso`, `token_expirado`, `sem_autorizacao`, `falha_do_provedor`, `erro_de_pedido` ou `rede`). A aba Execuções mostra um selo de reserva da assinatura e a frase do motivo, e a API devolve `motivoDaQueda` e `motivoDaQuedaRotulo`. A régua de chamadas sem preço conhece a origem nova e não a conta como furo de preço.
