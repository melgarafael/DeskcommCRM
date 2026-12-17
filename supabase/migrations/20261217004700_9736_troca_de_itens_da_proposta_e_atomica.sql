-- 20261217004700_9736_troca_de_itens_da_proposta_e_atomica.sql
-- manifest: Torna atômica a troca de itens da proposta (revisão, total, cabeçalho, remoção e inserção na mesma transação) numa função única usada pelo PATCH manual e pelo assistente (#6259).
--
-- Antes, as duas rotas gravavam o cabeçalho (nova revision + total), apagavam
-- os itens antigos e só então inseriam os substitutos, em requisições
-- separadas. Uma falha no INSERT (ou no DELETE) deixava a proposta com a
-- revisão e o total novos e sem os itens antigos — e o retry da mesma edição
-- virava 409 porque a revision otimista já tinha avançado.
--
-- A função roda tudo numa única transação (um statement): o UPDATE guardado
-- pela revision/status, o DELETE dos itens antigos e o INSERT dos novos. Se
-- qualquer passo falhar, o Postgres desfaz o statement inteiro e a proposta
-- continua exatamente como estava, inclusive permitindo repetir a edição.
-- A resolução de preço continua no código da aplicação (resolverItensDaProposta);
-- a função só grava o que a rota já resolveu. Devolve a nova revision, ou NULL
-- quando a proposta não está mais em rascunho naquela revision (409 na rota).
--
-- `security invoker`: a sessão continua sujeita à RLS das duas tabelas; o
-- token de integração usa service_role como nas demais escritas de proposta.
-- O filtro explícito por organization_id continua aqui como cinto.

create or replace function public.fn_proposta_substitui_itens(
  p_org uuid,
  p_proposal uuid,
  p_revision bigint,
  p_campos jsonb,
  p_total_cents bigint,
  p_pricing_status text,
  p_itens jsonb
)
returns bigint
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_revision bigint;
  v_campos jsonb := coalesce(p_campos, '{}'::jsonb);
begin
  if p_itens is not null and jsonb_typeof(p_itens) <> 'array' then
    raise exception 'proposta_itens_invalidos' using errcode = '22023';
  end if;

  update public.crm_proposals p
     set titulo = case when v_campos ? 'titulo' then v_campos->>'titulo' else p.titulo end,
         condicoes = case when v_campos ? 'condicoes' then v_campos->>'condicoes' else p.condicoes end,
         valid_until = case
           when v_campos ? 'valid_until' then (v_campos->>'valid_until')::date
           else p.valid_until
         end,
         prazo_dias_uteis = case
           when v_campos ? 'prazo_dias_uteis' then (v_campos->>'prazo_dias_uteis')::int
           else p.prazo_dias_uteis
         end,
         pagamento = case when v_campos ? 'pagamento' then v_campos->>'pagamento' else p.pagamento end,
         briefing_json = case
           when v_campos ? 'briefing_json' then v_campos->'briefing_json'
           else p.briefing_json
         end,
         total_cents = p_total_cents,
         pricing_status = p_pricing_status,
         revision = p_revision + 1
   where p.organization_id = p_org
     and p.id = p_proposal
     and p.revision = p_revision
     and p.status = 'rascunho'
  returning p.revision into v_revision;

  if v_revision is null then
    return null;
  end if;

  delete from public.crm_proposal_items i
   where i.organization_id = p_org
     and i.proposal_id = p_proposal;

  insert into public.crm_proposal_items (
    organization_id,
    proposal_id,
    product_id,
    descricao,
    quantidade,
    preco_unitario_cents,
    desconto_cents,
    position
  )
  select
    p_org,
    p_proposal,
    nullif(item->>'product_id', '')::uuid,
    item->>'descricao',
    (item->>'quantidade')::numeric,
    nullif(item->>'preco_unitario_cents', '')::bigint,
    coalesce(nullif(item->>'desconto_cents', '')::bigint, 0),
    (item->>'position')::numeric
  from jsonb_array_elements(coalesce(p_itens, '[]'::jsonb)) as item;

  return v_revision;
end;
$$;

revoke execute on function public.fn_proposta_substitui_itens(uuid, uuid, bigint, jsonb, bigint, text, jsonb) from public, anon;
grant execute on function public.fn_proposta_substitui_itens(uuid, uuid, bigint, jsonb, bigint, text, jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';
