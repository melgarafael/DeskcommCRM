-- manifest: fn_criar_lead_com_anexos — grava o card do clone e as linhas dos anexos numa transação só (#4544)
-- ---- o card clonado nasce com os anexos, na MESMA transação (migration 9707, #4544) ----
--
-- O passo único da troca de funil (`criarCloneNoFunil`) copiava os anexos DEPOIS
-- do INSERT do card, em instruções separadas. Quando o Storage recusava um
-- arquivo, o card já existia — e ficava no pós-venda sem o voucher, que é
-- exatamente o defeito da #4544 com outra roupa: o operador abre o card e não
-- encontra o documento. Repetir a automação achava a continuação pelo
-- `clonado_de` e a cópia era reposta, mas o estado intermediário ("card sem os
-- anexos") existia e era visível.
--
-- Esta função grava a linha do negócio e as linhas dos anexos numa transação
-- só: ou nasce o card COM tudo, ou não nasce nada. Quem chama copia os objetos
-- no Storage ANTES (o bucket não participa de transação de banco); se a cópia
-- falhar, não há INSERT — e o objeto que sobrar no bucket é recolhido pela
-- varredura de mídia vencida, porque não tem linha que o explique.
--
-- A lista de colunas do INSERT é montada a partir das CHAVES de `p_linha`, e
-- não escrita à mão: `createLeadHandler` é quem prepara a linha (posição,
-- moeda, dono, `created_by_user_id`…), e uma lista fixa aqui divergiria do
-- handler no primeiro campo novo — o card nasceria sem ele, calado. Colunas
-- ausentes do jsonb continuam caindo no default da tabela, como no INSERT
-- direto do PostgREST.
create or replace function public.fn_criar_lead_com_anexos(
  p_org uuid,
  p_linha jsonb,
  p_anexos jsonb
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_lead public.crm_leads%rowtype;
  v_linha jsonb;
  v_colunas text;
  v_valores text;
  v_anexo jsonb;
begin
  if p_linha is null or jsonb_typeof(p_linha) <> 'object' then
    raise exception 'lead_sem_linha' using errcode = 'PT400';
  end if;
  if p_org is null then
    raise exception 'lead_sem_organizacao' using errcode = 'PT400';
  end if;

  -- A organização é do pedido, não do corpo: o jsonb não escolhe onde escreve.
  v_linha := p_linha || jsonb_build_object('organization_id', p_org);

  select string_agg(format('%I', chave), ', ' order by chave),
         string_agg(format('r.%I', chave), ', ' order by chave)
    into v_colunas, v_valores
    from jsonb_object_keys(v_linha) as chave;

  execute format(
    'insert into public.crm_leads (%s) select %s from jsonb_populate_record(null::public.crm_leads, $1) r returning *',
    v_colunas, v_valores
  ) using v_linha into v_lead;

  if v_lead.organization_id is distinct from p_org then
    raise exception 'lead_de_outra_organizacao' using errcode = 'PT403';
  end if;

  -- Os anexos, na MESMA transação do INSERT acima: a recusa de qualquer linha
  -- desfaz o card. `field_key`/`storage_path` continuam presos ao card pela
  -- `crm_lead_attachments_storage_path_check`, e a linha carrega
  -- `clonado_do_attachment_id` (o vínculo com a origem e a chave da
  -- idempotência do índice único parcial).
  for v_anexo in select * from jsonb_array_elements(coalesce(p_anexos, '[]'::jsonb)) loop
    insert into public.crm_lead_attachments (
      organization_id, lead_id, field_key, file_name, file_size, mime_type,
      storage_path, created_by, clonado_do_attachment_id
    )
    select p_org, v_lead.id,
           v_anexo->>'field_key',
           v_anexo->>'file_name',
           coalesce((v_anexo->>'file_size')::bigint, 0),
           coalesce(v_anexo->>'mime_type', 'application/octet-stream'),
           v_anexo->>'storage_path',
           nullif(v_anexo->>'created_by', '')::uuid,
           nullif(v_anexo->>'clonado_do_attachment_id', '')::uuid
     where not exists (
       select 1 from public.crm_lead_attachments a
        where a.organization_id = p_org
          and a.lead_id = v_lead.id
          and a.storage_path = v_anexo->>'storage_path'
          and a.clonado_do_attachment_id is not distinct from
              nullif(v_anexo->>'clonado_do_attachment_id', '')::uuid
     );
  end loop;

  return to_jsonb(v_lead);
end;
$$;
revoke execute on function public.fn_criar_lead_com_anexos(uuid, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.fn_criar_lead_com_anexos(uuid, jsonb, jsonb)
  to service_role;

notify pgrst, 'reload schema';
