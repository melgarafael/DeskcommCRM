---
impacto: capacidade_nova
secao: alterado
titulo: O follow-up automático entra na fila mesmo depois de o atendimento ter sido encerrado
---
Um negócio que entrava numa etapa com follow-up depois de o atendimento do contato ter sido encerrado (ou resolvido, arquivado, com a demanda fechada) ficava fora da fila. Os gatilhos «Etapa do funil» e «Negócio criado» desistiam, a Central avisava e o único caminho era inscrever o contato pelo painel dele na conversa.

Agora os dois gatilhos seguem a mesma regra da inscrição manual: aproveitam o atendimento do evento quando ele ainda vale e, quando não vale, abrem o atendimento e inscrevem. Se o contato já tem um follow-up em andamento, nada muda: a conversa não é reaberta e ele não é inscrito de novo. Organização sem nenhum número conectado continua sem inscrever, e o motivo passa a aparecer no registro do evento (`sem_canal`).

**Atenção para quem opera:** a conversa encerrada volta a aparecer aberta na caixa de entrada no momento em que o card entra numa etapa com follow-up, antes do primeiro envio da sequência. A inscrição pelo painel do contato já se comportava assim. Nenhuma ação é necessária na atualização.

Contribuição de @webtecnica (#5745), a partir da issue #5501.
