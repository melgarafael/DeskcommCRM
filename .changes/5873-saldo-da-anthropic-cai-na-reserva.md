---
impacto: nada_mudou
secao: corrigido
titulo: A reserva de modelo assume quando a conta principal está sem saldo (400 da Anthropic)
---

A Anthropic sinaliza falta de crédito com **400** — o mesmo status de uma requisição malformada —, e a reserva de modelo configurada na versão do agente só caía em 429, 5xx e tempo esgotado. Com a conta principal vazia, a reserva ficava parada mesmo configurada e com saldo, o turno morria e a fila esperava a recarga até 6 h.

Agora a régua da reserva lê o **motivo no corpo** (`FRASES_DE_SEM_SALDO`, as mesmas frases que a fila e a faixa de saldo já usam) antes de olhar o status: um 400 com "credit balance is too low" vira o motivo `sem_saldo` e a chamada é refeita com a credencial de reserva, com o motivo registrado no log e na linha de `llm_calls` (origem `reserva_do_modelo`). Um 400 de corpo inválido continua **sem** cair: o mesmo payload seria recusado de novo pela outra credencial, e a troca de conta não conserta o pedido.

Nada muda para 429, 5xx, 401/402/403 e 422, nem para quem não configura reserva. Quando a reserva também falha, o erro dela continua sendo o que aparece em Execuções, mas o erro da principal segue junto na causa — é por ele que a fila reconhece o sem-saldo e mantém a espera de 6 h pela recarga.

Crédito: @webtecnica.
