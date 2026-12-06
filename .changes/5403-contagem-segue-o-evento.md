---
impacto: nada_mudou
secao: corrigido
titulo: Inbox — o número das abas acompanha o evento; fora do Inbox, o badge da fila continua nos 30 s
---

O número das abas do Inbox deixou de ser refeito por relógio: mensagem nova, mudança de dono, de
fila ou de status atualizam a contagem em segundos, sem a espera de até 30 s que existia antes. Se
o canal em tempo real cair sem aviso, o número se cura no mesmo tique de 45 s em que a lista se
cura (antes ficava parado até a rede de segurança de 5 min).

Fora do Inbox — Kanban, Agenda, menu lateral e barra inferior — o aviso "conversas esperando uma
pessoa" mantém a cadência de 30 s de antes: naquelas telas não há canal de eventos montado, e ele
não pode ficar mais lento do que já era. Conserto de @webtecnica.
