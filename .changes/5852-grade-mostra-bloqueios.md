---
impacto: capacidade_nova
secao: adicionado
titulo: A grade da Agenda mostra o serviço bloqueado e o aparelho locado
---

Clínicas que locam aparelhos travam um serviço sem fechar o dia do profissional:
o bloqueio de serviço, o bloqueio de recurso (o aparelho que saiu) e o ocupado
das "Agendas que bloqueiam este serviço". A IA e o painel de marcação já
respeitavam os três — a grade da Agenda mostrava o dia livre, e a equipe só
descobria ao tentar marcar.

Agora o dia aparece marcado, na mesma hora em que está bloqueado e com o motivo
que foi escrito: "Indisponível · Laser CO2 · Manutenção". A faixa é visualmente
diferente de "Fechado · Ana" (que é a pessoa fora): a palavra, a hachura e a
cor de aviso dizem que quem saiu foi o serviço ou o aparelho, e o resto do dia
continua marcável normalmente. Na visão de mês, o dia ganha o mesmo aviso.

A leitura não é uma segunda regra: sai de `fn_agenda_bloqueios_do_servico`, e o
ocupado das agendas externas vem de `fn_calendar_service_busy_ranges` — a MESMA
função que responde ao motor de disponibilidade. O que a grade desenha e o que a
IA recusa não podem discordar.

Contribuição de @webtecnica (#6118), a partir do relato de @DPalmercs na #5852.
