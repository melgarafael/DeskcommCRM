-- manifest: **A proposta com negócio segue o negócio.** A policy restritiva de `crm_proposals` olha o negócio quando ele existe, a conversa quando não há negócio, e a organização quando não há nenhum dos dois; itens e aviso da Central seguem a proposta.
--
-- A proposta com negócio é de quem enxerga o negócio. A que não tem negócio segue a conversa,
-- e a que não tem nenhum dos dois é da organização. Os itens e o aviso da Central seguem a
-- proposta. Restritiva: a policy de organização e a de papel continuam valendo.
do $proposta_do_negocio$
begin
  drop policy if exists crm_proposals_segue_o_negocio_ou_a_conversa on public.crm_proposals;
  create policy crm_proposals_segue_o_negocio_ou_a_conversa on public.crm_proposals
    as restrictive for all to authenticated
    using (case
      when lead_id is not null then exists (
        select 1 from public.crm_leads l
         where l.id = crm_proposals.lead_id
           and l.organization_id = crm_proposals.organization_id)
      when conversation_id is not null then exists (
        select 1 from public.conversations c
         where c.id = crm_proposals.conversation_id
           and c.organization_id = crm_proposals.organization_id)
      else true
    end)
    with check (case
      when lead_id is not null then exists (
        select 1 from public.crm_leads l
         where l.id = crm_proposals.lead_id
           and l.organization_id = crm_proposals.organization_id)
      when conversation_id is not null then exists (
        select 1 from public.conversations c
         where c.id = crm_proposals.conversation_id
           and c.organization_id = crm_proposals.organization_id)
      else true
    end);
end
$proposta_do_negocio$;

notify pgrst, 'reload schema';
