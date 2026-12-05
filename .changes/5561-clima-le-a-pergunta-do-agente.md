---
impacto: nada_mudou
secao: corrigido
titulo: O clima lê a última fala da equipe e não trata resposta curta como irritação
---

O classificador de sentimento recebia só a mensagem do cliente, sem nenhum turno anterior. Uma resposta curta a uma pergunta do próprio agente — «Nao» depois de «Você já é nosso cliente?» — chegava seca, era lida como frieza com o atendimento, caía abaixo do limiar e passava a conversa para a equipe no meio do roteiro. Agora o worker busca, antes de classificar, a última mensagem enviada pela equipe naquela conversa e manda o corpo junto de um bloco curto de contexto: a fala a que a mensagem pode estar respondendo e a regra de que responder o que foi perguntado — «sim», «não», «não sei», um nome, uma data — é neutro e não é hostilidade. Sem turno anterior, ou se essa consulta falhar, o classificador recebe exatamente o mesmo prompt de antes e nada muda. As faixas de nota, o limiar e o esquema de saída continuam iguais.

Contribuição de @webtecnica (#5561).
