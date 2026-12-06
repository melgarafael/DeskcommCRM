---
impacto: capacidade_nova
secao: adicionado
titulo: A janela de envio do número e a da campanha aceitam horário diferente por dia da semana
---

As duas janelas que valem para a prospecção passam a aceitar um horário próprio por dia da semana: o exemplo que abriu o pedido — segunda a sexta das 8h às 20h e sábado das 8h às 14h — deixa de exigir que o sábado abra até as 20h ou que a semana inteira encolha. Dia sem horário próprio continua usando o início e o fim de sempre, então toda janela já gravada vale exatamente como antes, sem migração de dados e sem ninguém reabrir a tela.

Na janela do número, o horário por dia também governa os lembretes, que já usavam essa mesma janela: no sábado, o lembrete respeita o fim do horário do sábado. A janela de resposta do agente continua com o horário único dela, como estava — são decisões separadas. O aviso de "fora da janela" e o cálculo de "próximo horário aberto" mostram e usam o horário do dia, não o par genérico. Por enquanto a entrada é a API: `horario_por_dia` no `PUT /api/v1/ai/pacing`, para a janela do número, e `config.janela.horario_por_dia`, para a janela da campanha. As telas ainda não mostram a grade de sete dias.
