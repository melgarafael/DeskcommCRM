---
impacto: nada_mudou
secao: corrigido
titulo: Com os casos desligados, o agente não anuncia mais a passagem para atendimento humano sem de fato acioná-la
---

Quando os casos humanos estão desligados (o padrão), o agente às vezes respondia "vou passar seu pedido para atendimento humano" e encerrava o turno sem chamar a ferramenta de passagem. O cliente lia o aviso, a conversa continuava com a IA e ninguém da equipe era acionado: nenhum aviso aparecia na Central e nenhum push saía. Agora, nessa mesma situação, a mensagem é barrada e devolvida ao modelo para ele chamar a passagem no mesmo turno (ou reescrever sem prometer a pessoa), e a frase "para atendimento humano" passou a ser reconhecida como promessa de passagem.
Se a passagem vem depois, a frase do próprio modelo é entregue ao cliente junto dela — na ordem de sempre, aviso e só então a passagem —, e não a frase genérica do sistema; se a passagem não vem, a frase retida não sai e o cliente não lê promessa que ninguém cumpre. O freio vale só para a fala do agente no turno de atendimento: a resposta aprovada por uma pessoa, o follow-up e os textos cadastrados no roteador seguem saindo como antes. A promessa de retorno ("nossa equipe vai te responder") e as mensagens comuns seguem como antes. Nada a fazer na atualização.

Crédito: @webtecnica (issue #5525 de @renatomprado).
