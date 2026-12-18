---
impacto: capacidade_nova
secao: adicionado
titulo: Horário do agente com janela que passa da meia-noite e horário próprio por dia da semana
---

O horário de funcionamento do agente agora aceita um horário próprio por dia da semana, além do par de sempre. Assim dá para atender só à noite (por exemplo, das 18h às 8h) e o fim de semana inteiro, sem gravar um horário trocado que o motor recusava.

Uma janela em que o fim não é depois do início termina no dia seguinte e pertence ao dia em que começa — inclusive para a regra de feriado nacional. Um dia sem horário próprio continua usando o início e o fim de sempre, e `00:00–00:00` vale como o dia inteiro. Sem o campo novo, ou com formato inválido, tudo funciona como antes: o agente não fica calado por configuração quebrada.

Na tela do agente, a aba Gatilho mostra a grade de sete dias com liga/desliga, início e fim, o aviso "termina no dia seguinte" e o atalho "Mesmo horário em todos os dias". Um aviso lembra que a janela de resposta do número (Conexões › Janela de resposta (horário local)) precisa ir de 0 a 24 para o agente responder de madrugada. Nenhuma ação é necessária na VPS.
