---
impacto: nada_mudou
secao: corrigido
titulo: O fechamento da prévia e os classificadores do turno gravam de quem é a chamada e qual run da prévia a causou
---

As chamadas de modelo que fecham o turno da prévia (o «checkpoint») e as que classificam estágio, promessa e manipulação nasciam sem duas informações que a tela e o fechamento do teste já sabiam usar: o agente dono da execução e o run de `ai_agent_runs` que a prévia abriu. A linha do checkpoint era gravada com essas duas colunas nulas, então o custo dela ficava fora do total que o teste mostra e a chamada não aparecia na aba Execuções do agente. Os testes simultâneos do mesmo agente também não conseguiam separar o que era de cada um por esse caminho.

Agora todo pedido de modelo do turno monta dono e elo num ponto único, e o fechamento e os três classificadores herdam os mesmos valores da chamada principal. Na prévia, a linha aponta para o run do teste e para o agente; no atendimento real continua sem elo de prévia, porque lá a chave é o job. Nada muda para quem opera: nenhuma coluna, tabela ou configuração nova, e o comportamento do agente é o mesmo.
