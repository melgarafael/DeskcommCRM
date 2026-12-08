---
impacto: nada_mudou
secao: adicionado
titulo: O golden set do promise_semantic e o roteiro que mede a troca de modelo
---

O `promise_semantic` e o `checkpoint` seguem no modelo do agente. O resolver já tinha escrito a condição para revê-los — golden set e reserva de formato testados, avaliação do fechamento aprovada — e agora existe o instrumento dessa condição: um golden set de 12 casos (6 frases que a camada semântica tem de barrar e 6 parecidas que não pode barrar, cada uma com o porquê) e o roteiro `scripts/avaliar-promessa.ts`, que roda o MESMO pedido e o MESMO parser da produção nos dois modelos e reprova a troca quando o modelo econômico deixa passar promessa, perde o aviso de que a equipe vai voltar a falar com o cliente, veta mais que o modelo do agente, ou quando alguma chamada falha.

Nenhum comportamento do produto mudou: nada entra em `PONTOS_DE_TIER_ECONOMICO` sem a medição que este PR instrumenta.
