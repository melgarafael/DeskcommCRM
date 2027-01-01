-- manifest: **A ligação feita que ninguém atendeu vira gatilho de automação UMA vez por ligação.** Um sistema de voz de fora do CRM avisa por `POST /api/v1/voice/ligacao-feita-nao-atendida` que a ligação que ele fez para um contato não foi atendida, e a rota publica `voice_call.outbound_unanswered` no `event_log` (entidade `contact`, o id da ligação no sistema de voz em `payload.call_id`). Quem avisa pode repetir o aviso (nova tentativa depois de um timeout, fila que reentrega), e cada linha a mais dispararia de novo o "tentamos te ligar". Este índice único parcial faz o banco recusar a segunda linha do mesmo `call_id` na mesma organização; a rota trata a recusa (`23505`) como "já publicado" e responde igual. Mesmo desenho de `event_log_routing_active_unique` (um índice parcial no `event_log`, restrito a um `event_type`). Espelho idempotente no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon. Gate: `lib/voip/evento-de-ligacao-feita-nao-atendida.test.ts` e `app/api/v1/voice/ligacao-feita-nao-atendida/route.test.ts`.
--
-- O índice é PARCIAL: só as linhas deste `event_type` entram. O custo é o da
-- leitura do `event_log` durante a criação (o predicado não usa índice
-- existente), uma vez, no `update.sh`. Um clone que rodou a rota antes do índice
-- pode ter o mesmo `call_id` duas vezes: a duplicata sai (fica a linha mais
-- antiga de cada ligação) no mesmo bloco em que o índice nasce, para que a
-- criação não falhe e deixe o banco sem a guarda.
do $ligacao_feita_nao_atendida$
begin
  delete from public.event_log e
   using (
     select id, row_number() over (
              partition by organization_id, payload ->> 'call_id'
              order by created_at, id) as n
       from public.event_log
      where event_type = 'voice_call.outbound_unanswered'
        and payload ->> 'call_id' is not null
   ) r
   where e.id = r.id and r.n > 1;

  create unique index if not exists event_log_ligacao_feita_nao_atendida_unica
    on public.event_log (organization_id, (payload ->> 'call_id'))
    where event_type = 'voice_call.outbound_unanswered';

  comment on index public.event_log_ligacao_feita_nao_atendida_unica is
    'Uma linha de voice_call.outbound_unanswered por ligação (payload.call_id) e organização: o aviso repetido pelo sistema de voz não dispara a automação duas vezes.';
end
$ligacao_feita_nao_atendida$;
