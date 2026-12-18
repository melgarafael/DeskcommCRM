-- 9740_atendente_desvincula_pessoa_da_empresa
--
-- manifest: **O Atendente passa a poder DESFAZER o vínculo pessoa↔empresa (piso do DELETE de `company_people`: `manager` → `agent`).** A 9370 deixou o Atendente criar empresa, pessoa e vínculo, mas o DELETE ficou em `manager`; quem ligou a pessoa à empresa errada não conseguia desligar sem chamar um Gerente. Só a política `company_people_delete` muda: o DELETE de `people` e de `companies` continua `manager` (apagar pessoa ou empresa é destrutivo e leva contatos e histórico junto), e o escopo por organização não muda (`organization_id in fn_user_org_ids()`). Desfazer o vínculo não apaga a pessoa nem a empresa, só a linha da junção. A rota `DELETE /api/v1/company-people/:id` e o botão "Remover" da ficha da pessoa e da empresa usam o mesmo piso.

drop policy if exists company_people_delete on public.company_people;
create policy company_people_delete on public.company_people
  for delete using (organization_id in (select public.fn_user_org_ids())
                    and public.fn_role_at_least(organization_id, 'agent'));
