---
impacto: nada_mudou
secao: corrigido
titulo: Trava de horário não lê duração como hora
---

A trava `horario_sem_fonte` do agente deixou de tratar duração como horário citado: "1h30", "1h de antecedência" e "8h antes" não disparam mais veto sozinhos, enquanto "9h30", "9h" e "14:00" continuam a ser conferidos contra a agenda. Sem isso, a resposta do agente era vetada por um horário que nunca foi dito.
