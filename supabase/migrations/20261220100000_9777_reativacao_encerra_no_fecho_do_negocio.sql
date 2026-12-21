-- manifest: **A proposta de retomar contato deixa de ficar `pending` quando o negócio fecha pelo quadro, pelo lote ou pelo `moveLeadHandler`.** Um gatilho `AFTER UPDATE OF status, stage_id` em `crm_leads`, com `WHEN (old.status = 'open' AND new.status IN ('won','lost'))`, marca como `expired` (com `decided_at = now()`) as propostas `pending` da mesma organização e do mesmo negócio em `crm_lead_reactivations`. Só escreve no banco; sem item na Central e sem linha na timeline. Propostas já `accepted` ou `dismissed` não mudam, nem as de outros negócios ou de outra organização; reabrir o negócio não ressuscita nada. Idempotente pela condição `status = 'pending'` e por `create or replace`/`drop trigger if exists`.
--
-- Por que um gatilho, e não três chamadas no código: o arrasto do quadro
-- (`app/api/v1/leads/[id]/move/route.ts`), o lote (`app/api/v1/leads/bulk/route.ts` +
-- `fn_mover_leads_em_lote`) e o `moveLeadHandler` (MCP, automação, IA) são escritores
-- diferentes da MESMA tabela, e qualquer caminho de fecho futuro entraria como um
-- quarto. O gatilho é a única porta por onde todos passam.
--
-- Por que `stage_id` também aparece no `UPDATE OF`: medido no Postgres 15. Os três
-- caminhos reais gravam SÓ `stage_id` — quem troca `status` para `won`/`lost` é o
-- gatilho `BEFORE UPDATE OF stage_id` (`trg_crm_lead_close_on_stage`). Um
-- `AFTER UPDATE OF status` sozinho NÃO dispara quando a coluna mudou dentro de um
-- gatilho `BEFORE`: o `UPDATE OF` olha a lista de colunas do comando, não o valor que
-- o `NEW` recebeu. Com `stage_id` na lista, o quadro, o lote e o handler disparam; o
-- `WHEN` continua sendo exatamente a transição `open` -> `won`/`lost`, então reabrir
-- (`won`/`lost` -> `open`) não casa e não ressuscita nada.
--
-- `security definer` para a escrita por cima da RLS alcançar também os caminhos sem
-- sessão de organização (automação/worker). A função não recebe argumento nem devolve
-- linha: o gatilho dispara sem EXECUTE, então as três origens (PUBLIC, o grant direto
-- a `anon` do ALTER DEFAULT PRIVILEGES e `authenticated`) perdem o privilégio.
-- Sem HTTP, sem coluna nova e sem item na Central/linha na timeline — mesmo efeito do
-- helper `encerraPropostaDeReativacao` do #6713.

create or replace function public.fn_encerra_reativacao_no_fecho_do_negocio()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  update public.crm_lead_reactivations
     set status = 'expired',
         decided_at = now()
   where organization_id = new.organization_id
     and lead_id = new.id
     and status = 'pending';
  return null;
end
$fn$;

revoke execute on function public.fn_encerra_reativacao_no_fecho_do_negocio() from public, anon;
revoke execute on function public.fn_encerra_reativacao_no_fecho_do_negocio() from authenticated;

drop trigger if exists trg_crm_leads_encerra_reativacao_no_fecho on public.crm_leads;
create trigger trg_crm_leads_encerra_reativacao_no_fecho
  after update of status, stage_id on public.crm_leads
  for each row
  when (old.status = 'open' and new.status in ('won', 'lost'))
  execute function public.fn_encerra_reativacao_no_fecho_do_negocio();
