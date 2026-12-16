-- manifest: o gatilho trg_meet_delivery_enqueue pega o mutex do contato só nos ramos que escrevem fora da linha do compromisso (job, aviso, a própria linha); o update que não cai em ramo nenhum (título, carimbo do lembrete) deixa de fechar ciclo com a edição do compromisso (40P01) (parte da #6302).
--
-- 9724 — #6302, parte 1. Corpo idêntico ao da última definição do baseline (0374), com uma
-- mudança: o `fn_service_lock` saiu da primeira linha e entrou em cada ramo que escreve,
-- logo antes da escrita. Assinatura, grants, gatilho e retorno não mudam.
--
-- O gatilho é AFTER INSERT OR UPDATE, sem filtro de coluna, e pedia o mutex do contato em
-- todo update, com a linha do compromisso já travada. `fn_appointment_change_core` pega o
-- mutex e depois trava a linha: o carimbo do lembrete (`agenda-reminder`) ou um título
-- trocado direto pela API, no mesmo compromisso, fechavam o ciclo. Nenhum gatilho de linha
-- consegue pegar o mutex antes da linha (BEFORE ROW também roda com ela travada), então a
-- parte que este gatilho consegue consertar é não pedir o mutex quando não vai escrever.
-- Os ramos que escrevem (cancelar com job apontado, link que falhou, enfileirar) continuam
-- invertidos contra a linha; eles e a trava da agenda que o guard pega ao mudar status ou
-- horário ficam para a parte 2, nos escritores.
-- Prova: tests/invariants/update-direto-no-compromisso-nao-fecha-ciclo.test.ts.

create or replace function public.fn_meet_delivery_enqueue()
returns trigger language plpgsql security definer set search_path=public as $$
declare jid uuid; b jsonb;
begin
 -- A MESMA ORDEM DE TRAVA das ~20 irmãs: contato PRIMEIRO, job_queue depois.
 -- Sem o mutex, este gatilho já segurava a linha do compromisso (é BEFORE/
 -- AFTER na própria calendar_appointments) e ia travar job_queue sem o mutex do
 -- contato, enquanto fn_meet_redact_contact (0229) pega o mutex do contato e só
 -- então mexe em job_queue. Duas ordens opostas sobre os mesmos dois recursos =
 -- deadlock (40P01) sob concorrência, e quem paga é o cliente com anonimização
 -- LGPD acontecendo enquanto um link de reunião é entregue.
 --
 -- O MUTEX SÓ NOS RAMOS QUE ESCREVEM FORA DA LINHA (#6302). Quando o gatilho
 -- roda, o UPDATE já segura a linha do compromisso, e quem segue a ordem do
 -- serviço (`fn_appointment_change_core`: mutex, depois `for update` na linha)
 -- faz o contrário. Pegar o mutex aqui em TODO update fechava ciclo com a
 -- edição mesmo quando o gatilho não ia escrever nada: o carimbo do lembrete
 -- ou um título trocado direto na tabela derrubavam uma das duas com 40P01.
 -- Agora cada ramo pega o mutex logo antes de escrever (job, aviso ou a própria
 -- linha), na mesma posição relativa de antes; o update que não cai em ramo
 -- nenhum não o pede. Os ramos que escrevem continuam com a ordem invertida
 -- contra a linha: isso é dos escritores diretos, não deste gatilho.
 -- ⚠️ `status` ENTRA AQUI, e a falta dele era um buraco REAL que só apareceu
 -- ao abrir a entrega para compromisso sem Meet.
 --
 -- A guarda olhava só `meeting_state='cancelled'` — o estado do LINK, não do
 -- compromisso. Enquanto a entrega exigia link pronto isso bastava por
 -- acidente: cancelar o compromisso cancelava o link junto. Sem Meet não há
 -- link para cancelar, e um compromisso CANCELADO passava a enfileirar
 -- entrega. O porteiro do envio recusaria depois (`a.status<>'cancelled'`),
 -- então o cliente não receberia nada — mas o job nasceria para morrer
 -- bloqueado, e a tela mostraria uma entrega a caminho que nunca sai.
 --
 -- Achado do @paulolimajr77, e foi o teste DELE que o pegou aqui.
 if new.status='cancelled' or new.meeting_state='cancelled' or new.meeting_delivery->>'state' in ('blocked','stale') then
  -- Sem job apontado, o update abaixo não alcança linha nenhuma.
  if new.meeting_delivery_job_id is null then return new;end if;
  perform public.fn_service_lock(new.organization_id,new.contact_id);
  update public.job_queue set status='failed',locked_at=null,locked_by=null,payload='{}',last_error='meet_delivery_stale'
   where organization_id=new.organization_id and id=new.meeting_delivery_job_id and kind='transactional_delivery' and status in ('pending','running');
  return new;
 end if;
 if new.meeting_state='failed' then
  perform public.fn_service_lock(new.organization_id,new.contact_id);
  perform public.fn_meet_notice(new.organization_id,new.id,'meeting_failed');
 end if;
 -- ⛔ ESPERAR O LINK VALE SÓ ONDE O LOCAL É O MEET.
 --
 -- Esta é a exigência mais fácil de esquecer e a pior de esquecer: num
 -- compromisso PRESENCIAL o `meeting_state` é `not_requested` para sempre,
 -- então a entrega era autorizada, o gatilho passava por aqui, devolvia sem
 -- enfileirar nada, e a entrega ficava em `waiting_for_link` PARA SEMPRE — em
 -- silêncio, sem job, sem aviso e sem erro. Foi o teste do autor que a achou.
 --
 -- Onde o local É o Meet, nada muda: sem link pronto não sai job, porque
 -- mandar uma reunião sem como entrar nela é pior que não mandar.
 if (new.location_kind='google_meet' and new.meeting_state<>'ready')
  or new.meeting_delivery->>'state'<>'waiting_for_link' then return new;end if;
 perform public.fn_service_lock(new.organization_id,new.contact_id);
 b:=new.meeting_delivery->'service_boundary';
 if not public.fn_meet_boundary_current(b) then
  update public.calendar_appointments set meeting_delivery=meeting_delivery||'{"state":"stale","error":"service_boundary_stale"}' where organization_id=new.organization_id and id=new.id;
  perform public.fn_meet_notice(new.organization_id,new.id,'service_boundary_stale');return new;
 end if;
 jid:=gen_random_uuid();
 insert into public.job_queue(id,organization_id,contact_id,kind,payload,run_after)
 values(jid,new.organization_id,new.contact_id,'transactional_delivery',jsonb_build_object('appointment_id',new.id,'meeting_request_id',new.meeting_request_id,
  'delivery_generation',new.meeting_delivery->>'generation','service_boundary',b,
  -- O MOTIVO decide a FRASE que o cliente lê. Ausente = `primeiro_envio`,
  -- que é o comportamento de antes desta migration e o certo para toda
  -- entrega que já estava na fila quando ela foi aplicada.
  'motivo',coalesce(new.meeting_delivery->>'motivo','primeiro_envio')),
  -- ANTIRREPETIÇÃO: a correção ESPERA antes de sair, e uma remarcação nova
  -- dentro da janela substitui esta. Sem a espera, arrastar o compromisso na
  -- grade viraria uma mensagem por arrasto.
  coalesce((new.meeting_delivery->>'nao_antes_de')::timestamptz, now()));
 update public.calendar_appointments set meeting_delivery_job_id=jid,meeting_delivery=meeting_delivery||'{"state":"queued"}'
  where organization_id=new.organization_id and id=new.id;
 return new;
end;$$;
revoke all on function public.fn_meet_delivery_enqueue() from public,anon,authenticated;
