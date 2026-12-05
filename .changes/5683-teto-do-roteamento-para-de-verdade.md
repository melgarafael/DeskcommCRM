---
impacto: nada_mudou
secao: corrigido
titulo: O campo "Tentativas antes de desistir" da distribuição passa a valer — esgotadas as tentativas, ela para e avisa uma vez
---

Na distribuição automática de atendimento, o campo "Tentativas antes de desistir" contava as tentativas mas não parava nada: esgotadas, a distribuição seguia tentando a cada 15 minutos para sempre, e o aviso "Uma conversa aguarda um responsável" reabria na Central a cada rodada. Agora, depois das tentativas configuradas, a distribuição para, avisa **uma vez** e a conversa fica no Inbox, sem dono e visível a toda a equipe — o texto do aviso deixa de prometer que "a distribuição continuará tentando" e diz que a conversa fica na fila esperando alguém.

A conversa volta a ser distribuída sozinha quando o cliente manda mensagem nova e quando o horário de atendimento abre. Quem prefere esperar mais antes de desistir estica o campo até 20 tentativas, com até 3.600 segundos entre elas, em Configurações → Distribuição de atendimento. Nenhuma ação é necessária na atualização. Obrigado a @webtecnica (#5683).
