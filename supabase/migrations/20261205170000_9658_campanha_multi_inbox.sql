-- manifest: campanha multi-inbox — meta de envios por dia em cada número (na ordem escolhida), intervalo sorteado entre envios e opção de enviar em qualquer horário
--
-- `metas_por_inbox` é a lista ordenada [{channel_session_id, meta}]: o motor enche o primeiro
-- número até a meta do dia e passa para o próximo. O número do lead é o da conversa dele
-- (conversations.channel_session_id): não há coluna nova no contato, para não haver duas verdades.
-- `intervalo_min_segundos`/`intervalo_max_segundos`: a próxima abordagem sai num tempo sorteado
-- dentro da faixa, em vez do passo fixo da velocidade. `sem_janela`: ignora a janela de horário
-- e o domingo. Os três ficam nulos/falsos nas campanhas que já existem, que seguem como antes.
alter table public.campaigns add column if not exists metas_por_inbox jsonb;
alter table public.campaigns add column if not exists intervalo_min_segundos integer;
alter table public.campaigns add column if not exists intervalo_max_segundos integer;
alter table public.campaigns add column if not exists sem_janela boolean not null default false;
