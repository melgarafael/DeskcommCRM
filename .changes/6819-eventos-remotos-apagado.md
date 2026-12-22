---
impacto: nada_mudou
secao: corrigido
titulo: Módulo morto de listagem de eventos do Google apagado e comentário da #6803 corrigido
---

O módulo morto de listagem de eventos do Google em `lib/agenda/google/` não tinha nenhum consumidor — só o próprio teste o importava. A leitura real da agenda é `googleTransport(...).page(...)` em `lib/agenda/google/calendar-executor.ts:200`, que chama `page()` em `lib/agenda/google/transport.ts:152` (endpoint `events.list` com `singleEvents=true`, `maxResults=250` e sem campo `fields` limitando título). Para eventos que não nasceram no CRM, o executor grava `title: null` (`lib/agenda/google/calendar-executor.ts:286`), e o banco repete isso em `fn_google_calendar` (`supabase/baseline.sql`).

- Apagados o módulo morto e o teste dele, sem referências restantes no repositório.
- Os casos do teste removido que ainda não estavam cobertos foram portados para `tests/unit/agenda-google-transport.test.ts` (constância de `singleEvents`, `maxResults` e janela `timeMin`/`timeMax`) e `tests/unit/agenda-google-sync-worker.test.ts` (token adiantado não conclui página; rede caída/corpo ilegível fecham em `failed` sem lançar).
- O comentário da #6803 que dizia que a conexão lê a ocupação por `freebusy` foi corrigido com um comentário novo apontando o código real. O aviso publicado pelo #6817 já informa que, dos outros eventos, fica guardado só o horário, nunca o título nem a descrição.

Refs #6819, #6803, #6817.
