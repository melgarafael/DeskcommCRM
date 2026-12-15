---
impacto: nada_mudou
secao: corrigido
titulo: Lembrete e edição do mesmo compromisso deixam de se derrubar
---

Quando o lembrete do compromisso era marcado, ou o título era trocado pela API, no mesmo instante em que alguém editava aquele compromisso, o banco podia derrubar uma das duas operações com erro de bloqueio. Agora essas atualizações, que não mexem na entrega da reunião, não esperam mais pela trava do atendimento do contato, e as duas concluem. A entrega da reunião segue protegida como antes. Não há ação para quem opera a VPS.

Contribuição de @angelusbr (#6302).
