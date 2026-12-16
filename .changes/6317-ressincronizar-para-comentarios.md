---
impacto: nada_mudou
secao: corrigido
titulo: Conexões sociais antigas avisam que precisam de ressincronizar para receber comentários
---

Conexões de redes sociais criadas antes de o CRM passar a assinar o evento de
comentário têm a assinatura do webhook sem `comment.received`, e por isso não
recebem comentário nenhum até alguém clicar em "Ressincronizar webhook". A tela
não avisava: o cartão da conta e o editor da regra de comentário agora mostram
o aviso "Ressincronize o webhook para receber comentários." quando a conexão
está nessa situação. Conexões novas, que já gravaram a lista atual de eventos,
não mostram o aviso.

O aviso da regra aparece apenas no gatilho de comentário do Instagram. O CRM
não ressincroniza sozinho: não há cron que já toque o webhook social, e a
leitura do estado do webhook continua sem escrever no provedor.

Contribuição de @webtecnica, a partir da issue #6317.
