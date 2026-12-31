-- manifest: **A assinatura cancelada de organização ativa que já recebeu o aviso final volta para a reconciliação, e a empresa passa a ser suspensa no fim do período pago (#6515).** `fn_cobranca_reconciliaveis()` deixava de fora a linha `estado = 'cancelada'` de organização ativa, salvo checkout dos últimos 30 dias: o cron (`lib/cobranca/rodada.ts`) só relê o que a função devolve, `relida_em` envelhecia e a régua — que só suspende com leitura do provedor da última hora — nunca suspendia quem cancelou no fim do período pago. O `where` ganha o ramo `(o.status = 'active' and a.ultimo_aviso = 'suspende_em_breve')`: a cancelada que já recebeu o aviso final entra e o `precisa_reler` que já existia a relê a cada hora; a cancelada antiga sem aviso continua fora. Corpo vigente da 0601 preservado; assinatura, `search_path`, `security invoker` e grants inalterados. Idempotente. Espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon. Gate: `tests/invariants/cobranca-reconciliacao.test.ts`.
--
-- ── D. quem a reconciliação relê: um predicado só ────────────────────────────
-- A reconciliação (cron da cobrança, §8) relê pela API as assinaturas com
-- provedor cujo estado ainda pode mudar sem aviso nosso: toda não cancelada; a
-- cancelada de org suspensa POR COBRANÇA (pode ter reassinado e pago por boleto
-- com o webhook perdido); a cancelada com checkout dos últimos 30 dias (o
-- checkout pode ter virado pagamento); e a cancelada de org ATIVA que já
-- recebeu o aviso final (`suspende_em_breve`): o Asaas não manda mais aviso
-- depois do DELETE e a régua só suspende com leitura do provedor da última
-- hora, então é o `precisa_reler` abaixo que a relê a cada hora até suspender.
-- `precisa_reler` diz quem entra na
-- rodada: nunca lida, lida há mais de 6h, ou com o aviso final dado em org
-- ativa e sem leitura da última hora (a régua só suspende com leitura < 1h).
-- A Visão geral de /admin/cobranca lê max(relida_em) deste MESMO conjunto.
-- INVOKER: quem chama é o service_role, que já lê as duas tabelas.
create or replace function public.fn_cobranca_reconciliaveis()
returns table (organization_id uuid, relida_em timestamptz, precisa_reler boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select a.organization_id,
         a.relida_em,
         (a.relida_em is null
          or a.relida_em < now() - interval '6 hours'
          or (o.status = 'active'
              and a.ultimo_aviso = 'suspende_em_breve'
              and a.relida_em < now() - interval '1 hour')) as precisa_reler
    from public.cobranca_assinaturas a
    join public.organizations o on o.id = a.organization_id
   where a.provedor is not null
     and (a.estado <> 'cancelada'
          or (o.status = 'suspended' and o.suspended_kind = 'cobranca')
          or a.checkout_expira_em > now() - interval '30 days'
          or (o.status = 'active' and a.ultimo_aviso = 'suspende_em_breve'));
$$;

revoke execute on function public.fn_cobranca_reconciliaveis() from public, anon, authenticated;
grant execute on function public.fn_cobranca_reconciliaveis() to service_role;
