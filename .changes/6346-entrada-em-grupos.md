---
impacto: capacidade_nova
secao: adicionado
titulo: API de entrada em grupos do WhatsApp: pendentes, aprovação, recusa e remoção
---

Entram as rotas `/api/v1/channel-sessions/[id]/groups/...` para controlar a
entrada em grupo do WhatsApp, por sessão ou por token `dsk_…`:

- **O controle de entrada por API nasce desligado, por número**: as rotas
  chamadas com token `dsk_…` só respondem depois que um Gerente liga
  "Permitir controle de entrada por API" em Conexões › Grupos naquele número
  (`PUT /api/v1/channel-sessions/[id]/groups` com
  `{ controle_de_entrada_por_api: true }`, gravado no `metadata` da conexão).
  Desligado — ou ausente, que é o padrão —, a chave recebe 403
  `controle_de_entrada_por_api_desligado` sem tocar no WhatsApp; a chave de API
  nunca liga o interruptor sozinha. A sessão de Gerente (a tela) não depende
  dele, porque é por ela que o interruptor é ligado;
- `membership-approval` (GET/PUT) liga e desliga a exigência de aprovação de entrada e confirma relendo;
- `join-requests` (GET) lista os pedidos pendentes com `requester_id` (`@lid`), `lid`, `phone` (só quando o `pn` prova o telefone), método e horário;
- `join-requests/approve` (POST) aprova **pelo telefone conferido**, mesmo quando o membro chega como `@lid`; sem pedido que confira, ou com mais de um, responde 409 e **não recusa ninguém** — o pedido fica pendente para uma pessoa decidir;
- `join-requests/reject` (POST) recusa **somente** o `requester_id` explícito que está na fila de pendentes; id velho ou errado não tira ninguém;
- `participants/remove` (POST) remove o participante cujo telefone confere (o JID pode ser `@lid`); sem confirmação ou com mais de um candidato, ninguém é removido e a resposta 409 avisa a equipe.

Todos os gestos ficam registrados na auditoria (`channel.group_*`), inclusive
ligar/desligar o interruptor por número (`channel.group_api_control_changed`).
Nesta fatia ficam de fora a tela do grupo e o gatilho de automação (pagou →
aprova, deixou de pagar → remove), que dependem de decisão do mantenedor sobre
onde a regra mora.
