---
impacto: capacidade_nova
secao: corrigido
titulo: Uma reserva externa na agenda Google compartilhada pode ocupar uma vaga, e não o serviço inteiro
---

Numa clínica com duas profissionais e duas salas, uma única reserva feita no site caía na agenda Google compartilhada ("Site") e o serviço inteiro ficava indisponível no horário: o agente respondia "16h ocupado" com uma profissional e uma sala livres. A checagem só perguntava se existia algum evento opaco no intervalo, e a agenda do serviço ainda marcava cada profissional como ocupado.

O serviço ganhou a opção **"Cada evento desta agenda ocupa uma vaga"** na aba Google da configuração do serviço. Ela nasce desligada: quem não ligar continua com o comportamento atual, em que um evento opaco na agenda ligada bloqueia o serviço. Ligada, a checagem conta quantos eventos externos são simultâneos e compara com as vagas que o serviço já declara. No modo "Individual por profissional", cada evento externo consome uma profissional livre — as vagas são contadas sobre todos os profissionais habilitados, também quando o profissional é escolhido explicitamente, e o horário só passa se o dono estiver entre os livres e sobrar ao menos uma vaga. No modo "Coletivo com capacidade", o evento externo soma como uma reserva de uma pessoa contra o teto do serviço. No "Coletivo sem limite" não há vaga a consumir, então nada bloqueia. Com a opção ligada, as agendas do serviço deixam de tornar cada profissional ocupado: só a agenda pessoal de cada um (`counts_for_conflicts` da conexão dele) tira alguém da lista. Serviço sem agenda Google ligada continua exatamente como estava, e a chave `busy` da checagem de disponibilidade segue existindo, ao lado da contagem nova, para quem só lia o booleano. O teto de vagas por dia e a ordem de preferência dos profissionais continuam valendo com a opção ligada.

Na atualização, a coluna da opção nasce desligada: nada muda até alguém ligar o interruptor por serviço. Quem quiser a contagem por vaga liga a opção na aba Google de cada serviço com agenda compartilhada.

Contribuição de @webtecnica, a partir da issue #5263.
