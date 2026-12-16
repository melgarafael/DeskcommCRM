---
impacto: nada_mudou
secao: corrigido
titulo: O Realtime solta o canal com a aba em segundo plano e para o poller de postgres_changes
---

O poller de `postgres_changes` do Supabase respondia por cerca de 66% do tempo do banco em produção e ficava ligado enquanto existisse qualquer aba do CRM, inclusive escondida. Agora o `useRealtimeChannel` — ponto único de todas as assinaturas — remove o canal depois de 60 s com a aba em segundo plano e, ao voltar, reassina e invalida as consultas afetadas. Troca rápida de aba (menos de 60 s) não derruba o canal. Os dois canais de alerta (`useInboundMessageAlerts` e `useInboundCallAlerts`), que existem justamente para avisar com a aba escondida, continuam de pé. Nada muda para quem usa o sistema com a aba visível.

Contribuição de @webtecnica, a partir da issue #6138.
