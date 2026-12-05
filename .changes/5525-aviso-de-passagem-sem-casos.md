---
impacto: nada_mudou
secao: corrigido
titulo: Com os casos desligados, o agente não anuncia mais a passagem para atendimento humano sem de fato acioná-la
---

Quando os casos humanos estão desligados (o padrão), o agente às vezes respondia
"vou passar seu pedido para atendimento humano" e encerrava o turno sem chamar a
ferramenta de passagem. O cliente lia o aviso, a conversa continuava com a IA e
ninguém da equipe era acionado: nenhum aviso aparecia na Central e nenhum push
saía. Agora, nessa mesma situação, a mensagem é barrada e devolvida ao modelo
para ele chamar a passagem no mesmo turno (ou reescrever sem prometer a pessoa).
Se a passagem vem, a frase do próprio modelo é entregue ao cliente junto dela —
na ordem de sempre, aviso e só então a passagem —, e não a frase genérica do
sistema. A promessa de retorno ("nossa equipe vai te responder") e as mensagens comuns
seguem como antes. Conserto de @webtecnica, a partir da issue #5525. Nada a fazer
na atualização.
