---
impacto: capacidade_nova
secao: adicionado
titulo: Inscrição em lote num follow-up com ritmo por número — "no máximo N por dia"
---

A fila de follow-ups ganhou `POST /api/v1/ai/followups/enrollments/bulk`: escolha o fluxo, os
contatos e o ritmo ("até 20 por dia por número, a partir de amanhã às 10h") e o servidor
distribui o início de cada inscrição nos dias, no fuso da instalação. Antes, inscrever 92
negócios de uma vez fazia dezenas de primeiras mensagens saírem do mesmo número na mesma
janela — o padrão que já rendeu bloqueio de 12 horas.

A resposta traz a prévia por número (quantos entram por dia, quantos dias) e o motivo de cada
recusa, que não derruba o lote. Cada contato aceito continua sendo uma inscrição normal,
visível e cancelável na fila. A inscrição individual não mudou: continua imediata.

O teto de `por_dia` vale **por lote**: dois lotes no mesmo número e no mesmo dia podem somar
até o dobro de `por_dia`. Contar o que já está agendado exigiria cruzar `followup_enrollments`
com a conversa mais recente de cada contato (o número não é coluna da inscrição) e uma contagem
por dia e por número; fica registrado como limite conhecido desta primeira entrega.
