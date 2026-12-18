---
impacto: nada_mudou
secao: corrigido
titulo: Quem atende o dia inteiro não sai mais do plantão às 23h59
---

Quem publicou a jornada 00:00–23:59 (o dia inteiro, do jeito que a tela permite escrever) saía do plantão e do roteamento entre 23:59 e a meia-noite, todo dia: o selo da tela Equipe deixava de dizer "de plantão" e a conversa que chegava nesse minuto voltava para a fila. O turno noturno dividido (22:00–23:59 + 00:00–06:00) perdia esse minuto toda noite. Agora o fim 23:59 cobre o dia até a meia-noite, no selo, no roteamento, no horário das filas e na Agenda, e a API aceita também 24:00 como fim de janela. Os outros horários de fim continuam iguais: uma jornada até as 18:00 termina às 18:00.

Nenhuma ação necessária na VPS: quem já salvou 23:59 passa a valer até a meia-noite sem editar nada.
