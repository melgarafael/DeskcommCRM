---
impacto: capacidade_nova
secao: adicionado
titulo: API de entrada em grupos do WhatsApp: pendentes, aprovação, recusa e remoção
---

Entram as rotas `/api/v1/channel-sessions/[id]/groups/...` para controlar a
entrada em grupo do WhatsApp, por sessão ou por token `dsk_…`:

- `membership-approval` (GET/PUT) liga e desliga a exigência de aprovação de entrada e confirma relendo;
- `join-requests` (GET) lista os pedidos pendentes com `requester_id` (`@lid`), `lid`, `phone` (só quando o `pn` prova o telefone), método e horário;
- `join-requests/approve` (POST) aprova **pelo telefone conferido**, mesmo quando o membro chega como `@lid`; sem pedido que confira, ou com mais de um, responde 409 e **não recusa ninguém** — o pedido fica pendente para uma pessoa decidir;
- `join-requests/reject` (POST) recusa **somente** o `requester_id` explícito que está na fila de pendentes; id velho ou errado não tira ninguém;
- `participants/remove` (POST) remove o participante cujo telefone confere (o JID pode ser `@lid`); sem confirmação ou com mais de um candidato, ninguém é removido e a resposta 409 avisa a equipe.

Todos os gestos ficam registrados na auditoria (`channel.group_*`). Nesta
fatia ficam de fora a tela do grupo e o gatilho de automação (pagou → aprova,
deixou de pagar → remove), que dependem de decisão do mantenedor sobre onde a
regra mora.
