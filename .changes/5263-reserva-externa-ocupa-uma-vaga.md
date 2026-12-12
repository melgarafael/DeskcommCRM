---
impacto: capacidade_nova
secao: corrigido
titulo: Uma reserva externa na agenda Google compartilhada ocupa uma vaga, e não o serviço inteiro
---

Numa clínica com duas profissionais e duas salas, uma única reserva feita no site caía na agenda Google compartilhada ("Site") e o serviço inteiro ficava indisponível no horário: o agente respondia "16h ocupado" com uma profissional e uma sala livres. A checagem só perguntava se existia algum evento opaco no intervalo, e a agenda do serviço ainda marcava cada profissional como ocupado.

Agora a checagem conta quantos eventos externos são simultâneos e compara com as vagas que o serviço já declara. No modo "Individual por profissional", cada evento externo consome uma profissional livre; com duas livres e uma reserva externa o horário volta a ser oferecido, e o bloqueio reaparece quando as vagas acabam. No modo "Coletivo com capacidade", o evento externo soma como uma reserva de uma pessoa contra o teto do serviço. No "Coletivo sem limite" não há vaga a consumir, então nada bloqueia. As agendas do serviço deixam de tornar cada profissional ocupado: só a agenda pessoal de cada um (`counts_for_conflicts` da conexão dele) tira alguém da lista. Serviço sem agenda Google ligada continua exatamente como estava, e a chave `busy` da checagem de disponibilidade segue existindo, agora derivada da contagem, para quem só lia o booleano.

Nada a fazer na atualização: nenhuma coluna, opção ou configuração nova. Quem tinha uma agenda compartilhada ligada ao serviço passa a ver os horários que antes sumiam.

Contribuição de @webtecnica, a partir da issue #5263.
