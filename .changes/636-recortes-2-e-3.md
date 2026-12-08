---
impacto: nada_mudou
secao: alterado
titulo: O turno do agente passa a deixar o rastro do envio e a decidir num módulo próprio quais avisos um veto dispara
---

O turno do agente já registrava a decisão de cada tentativa de envio em `before_send_traces` e o resumo do turno em `agent_turn_traces`, mas os dois viviam longe do turno: para responder "com quantas tentativas esta mensagem saiu, e o que cada uma decidiu" era preciso juntar as duas tabelas na mão. O turno agora deixa o elo em memória — turno, tentativa, decisão (gate e código do veto) e o envio que ela produziu — e loga o resumo uma vez por turno. O elo é montado por lista branca de campos: corpo da mensagem, texto do cliente e mensagem de ensino do veto nunca entram nele. Nenhum comportamento muda: a decisão de enviar continua na mesma cadeia, nada é consultado no banco por mensagem e um turno que não tentou enviar não gera rastro. Toda passagem pela cadeia depois de o rastro nascer vira elo, inclusive a troca de agente, a pergunta do roteiro e o aviso ao cliente quando a conversa passa para a equipe.

Na mesma direção, os três avisos que um veto pode disparar para a equipe (teto de respostas, interlocutor automático, limite da rede) saíram de três condições aninhadas dentro de `send_message` para um módulo com decisão pura (`avisosDoVeto`) e um executor que só chama as ações pedidas. Prévia continua sem avisar, e a ordem e o efeito de cada aviso são os de antes.

Contribuição de @webtecnica (#636).
