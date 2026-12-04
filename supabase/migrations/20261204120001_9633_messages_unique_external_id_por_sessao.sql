-- manifest: **O unique de `messages` passa a ser por sessão de canal (#5612, de @Villa-Nova-Cont).** `(organization_id, external_id)` vira `(organization_id, channel_session_id, external_id)`. Dois números da mesma empresa no mesmo grupo recebem a mensagem de um terceiro com o MESMO id; a conversa de grupo é por sessão, e a chave antiga recusava a segunda cópia, que o ingest de grupo tratava como duplicada e descartava calado. A chave nova é mais larga que a antiga: nenhum dado existente a viola, então não há dedup antes.
--
-- Num bloco só, com o ADD antes do DROP: entre os dois a tabela nunca fica sem
-- guarda de duplicata. `channel_session_id` é NOT NULL, então NULL não fura a chave.
do $unique_por_sessao$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'messages_org_session_external_id_unique'
                    and conrelid = 'public.messages'::regclass) then
    alter table public.messages
      add constraint messages_org_session_external_id_unique
      unique (organization_id, channel_session_id, external_id)
      deferrable initially deferred;
  end if;
  alter table public.messages drop constraint if exists messages_org_external_id_unique;
end
$unique_por_sessao$;
