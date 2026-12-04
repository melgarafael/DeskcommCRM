---
impacto: capacidade_nova
secao: adicionado
titulo: A IA, ao passar a conversa para humano, entrega a quem é o dono
---

O item 3 da #3804: numa agência, a Andreia vende e o card vai para o pós-venda
com ela como responsável; quando o cliente volta a falar e a IA passa o
atendimento a um humano, a conversa ia para uma **pessoa fixa** (a mesma para a
equipe toda) ou para o rodízio — a venda da Andreia caía no colo de outra pessoa,
que não sabe o que foi combinado.

Agora a organização pode ligar, em `organizations.settings.atendimento.
destino_do_handoff`, o MESMO objeto que a ação de atribuir já aceita
(`{ modo: "destino", destinos, fallback }`), e o handoff chama a MESMA função —
`resolverDestinoDoAtribuir` — com a MESMA régua de vínculo (membro ativo, não
`viewer`). Não há segunda função nem segunda ordem de preferência: responsável do
negócio → dono da carteira → fallback obrigatório.

A chave tem **superfície**: Configurações → Distribuição de atendimento ganhou o
bloco "Quando a IA passa a conversa para uma pessoa, para quem ela vai?", e a
rota `/api/v1/settings/routing` grava a decisão na árvore exata que o handoff lê,
com auditoria. Antes disso a configuração existia no código e não existia no
produto — num self-host, só `UPDATE` à mão no jsonb.

Sem a chave (ausente, `modo` diferente, valor torto), nada muda: nenhuma leitura
de negócio ou contato, nenhuma escrita, e o comportamento de hoje segue byte a
byte. Desligar é apagar a chave, e aí a conversa volta a ficar na fila da Central.
Sem nenhum destino servindo, o fallback escolhido na tela decide — rodízio, ou a
fila: nunca uma pessoa escolhida no escuro. É jsonb, então **não houve migration**.

**Dono pausado ou fora do horário não recebe**: a disponibilidade é um elo da
cadeia, na mesma régua do handoff do MCP (`estaDePlantao`, a mesma conta de
`loadEligibleAttendants`). Dono com o plantão desligado (`pausado`) ou com a
jornada fechada naquele instante (`fora_do_horario`) conta como **recusado**: a
cadeia anda e o fallback é quem recebe — a conversa nunca fica com quem não está
atendendo, nem sem destino por causa disto. Quem não tem linha de plantão (a
organização não usa o recurso) e leitura que falha continuam recebendo: só o
sinal explícito recusa. O modo `destino` da ação de atribuir (#3822) não muda.

**Pedido explícito vence a configuração**: um agente externo que chama
`crm_request_human_handoff` com `target_user_id` e cuja pessoa pedida pode receber
agora (a régua do rodízio do canal) recebe a conversa para essa pessoa, e a
entrega ao dono não roda. Pessoa pedida que não pode receber deixa a entrega ao
dono agir, como se o alvo não tivesse sido pedido.
