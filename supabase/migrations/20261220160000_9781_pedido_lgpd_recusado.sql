-- manifest: **O pedido LGPD pode ser RECUSADO (#6680).** O CHECK de `lgpd_requests.status` passa a aceitar `refused`, gravado pela rota nova `POST /api/v1/lgpd/requests/[id]/refuse` (só admin, motivo obrigatório, auditoria `lgpd.request_refused`). Antes, a única saída de um pedido `received` era aprovar — destrutiva — ou ficar alarmando no prazo para sempre (o pedido derivado do #6717 e o `store/redact` retido pela trava da reinstalação recente). `refused` é terminal: o aviso de prazo o ignora e os workers de exportação e anonimização o pulam. Idempotente: a troca do CHECK só roda quando ele ainda não aceita `refused`. Sem dado a corrigir (estado novo), sem função criada.
--
-- Drop e add dentro de um bloco DO: o `update.sh` reaplica o baseline SEM
-- `ON_ERROR_STOP`, e um drop solto seguido de um add que falhasse deixaria a
-- tabela sem guarda nenhuma. No bloco, a falha do add desfaz o drop junto.
--
-- A lista repete os seis valores de hoje (`received`, `processing`,
-- `completed`, `failed`, `expired`, `pending_review` — este da 0651) e
-- acrescenta `refused`.

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'public.lgpd_requests'::regclass
       and conname = 'lgpd_requests_status_check'
       and pg_get_constraintdef(oid) like '%''refused''%'
  ) then
    alter table public.lgpd_requests drop constraint if exists lgpd_requests_status_check;
    alter table public.lgpd_requests add constraint lgpd_requests_status_check
      check (status = any (array['received'::text, 'processing'::text, 'completed'::text,
                                 'failed'::text, 'expired'::text, 'pending_review'::text,
                                 'refused'::text]));
  end if;
end
$$;
