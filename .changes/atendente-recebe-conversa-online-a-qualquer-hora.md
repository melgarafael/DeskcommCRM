---
impacto: capacidade_nova
secao: adicionado
titulo: O atendente pode receber conversa online a qualquer hora, sem mexer na jornada da Agenda
---
Em Equipe › Atendimento, cada atendente ganha, embaixo da jornada, a chave "A qualquer hora". A jornada de horários continua servindo às visitas da Agenda, e o roteamento (rodízio e passagem da IA para a equipe), a etiqueta "De plantão" e os avisos de mensagem nova deixam de olhar essa jornada para quem ligar a chave. É para quem atende cliente por mensagem fora do expediente das visitas, como na venda de imóveis. A chave "Disponível" continua mandando: desligada, a pessoa não recebe nada. A chave vem desligada, então ninguém muda de comportamento na atualização, e a migration só acrescenta uma coluna (e faz a chave acordar o rodízio, como já fazia a jornada). A API de disponibilidade e a ferramenta `crm_list_available_attendants` passam a devolver `online_any_time`. Crédito: @xofrd.
