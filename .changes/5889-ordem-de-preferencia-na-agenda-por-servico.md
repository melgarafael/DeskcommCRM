---
impacto: capacidade_nova
secao: adicionado
titulo: A agenda por serviço passa a respeitar a ordem de preferência entre profissionais
---

Quando mais de um profissional está livre no mesmo horário de um serviço, o horário ia sempre para o de menor id de usuário — um UUID sem relação com o negócio. Agora a clínica escolhe a ordem em **Configurações da Agenda · Programação**: a lista de profissionais habilitados pode ser reordenada, e a posição fica gravada no serviço. Quem não estiver na lista entra depois, na ordem determinística de antes.

A preferência só desempata entre profissionais **livres**: bloqueio do serviço ou do profissional, ocupação da agenda, jornada e recurso continuam recusando a reserva, e a recusa por recurso continua mandando. Nenhuma reserva existente muda; serviços já configurados seguem no comportamento atual até a ordem ser salva.

Contribuição de @webtecnica (#6125).
