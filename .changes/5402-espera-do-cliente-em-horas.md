---
impacto: capacidade_nova
secao: adicionado
titulo: A regra «quando ficar sem mensagem» aceita prazo em horas (12 a 72) quando quem está sem resposta é o cliente
---

Até aqui, a automação «quando o contato ficar sem mensagem» só aceitava prazo
em dias, e o menor prazo era 1 dia. Para um lead novo que está esperando
resposta, 24 horas já é tarde.

Agora, quando a regra olha o silêncio do cliente, ela aceita prazo em horas,
de 12 a 72 (`horas` no `trigger_config`, no lugar de `dias`). A contagem começa
na última mensagem que o cliente mandou, e o envio da própria automação não a
reabre. Contato que nunca escreveu não dispara essa regra.

O silêncio da equipe e o de qualquer lado continuam só em dias, com o mínimo de
1 dia de sempre. No de qualquer lado, cada envio da automação reabre a
contagem: em horas, a mesma regra mandaria mensagem a cada 12 horas para o
mesmo contato. As regras em dias que já existem não mudam.

Por enquanto a regra em horas é criada pela API. O editor da tela ainda não
tem o seletor de unidade, mas abre e salva uma regra em horas sem trocá-la por
1 dia.

Contribuição de @webtecnica.
