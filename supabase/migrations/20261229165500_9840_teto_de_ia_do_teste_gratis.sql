-- manifest: teto de IA próprio do teste grátis (cobranca_planos.teto_ia_teste_usd_cents), para oferecer teste sem cartão com o custo de cada conta conhecido.
--
-- 9840 — O teto de IA do plano foi dimensionado para quem PAGA o mês
-- inteiro. No teste sem cartão, uma conta que nunca vai pagar podia gastar o mesmo
-- valor em duas semanas. O dono da instalação passa a declarar um teto só para o
-- teste; nulo mantém o comportamento de sempre.
--
-- A régua fica no banco, na função que o motor já consulta antes de cada resposta
-- (`fn_limite_do_plano`). Quem assina no meio do teste (`assinaturas_vivas > 0`) passa
-- ao teto do plano na hora, mesmo que a 1ª cobrança só venha no fim do teste: é a
-- saída de quem bateu no teto do teste.

alter table public.cobranca_planos
  add column if not exists teto_ia_teste_usd_cents integer;

do $c$ begin
  if not exists (select 1 from pg_constraint where conname = 'cobranca_planos_teto_ia_teste_minimo') then
    alter table public.cobranca_planos
      add constraint cobranca_planos_teto_ia_teste_minimo check (teto_ia_teste_usd_cents >= 100);
  end if;
end $c$;

comment on column public.cobranca_planos.teto_ia_teste_usd_cents is
  'Teto de IA do mês, em centavos de dólar, enquanto a empresa está no teste grátis e ainda não assinou. Nulo = vale o teto do plano. Vale o menor dos dois. Lida por fn_limite_do_plano.';

create or replace function public.fn_limite_do_plano(p_org uuid, p_recurso text)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v record;
begin
  if p_recurso is null or p_recurso not in ('assentos', 'canais', 'ia_usd_cents') then
    raise exception 'recurso_do_plano_invalido' using errcode = '22023';
  end if;
  if not public.fn_cobranca_ligada() then
    return null;
  end if;
  select a.estado = 'trial' and a.assinaturas_vivas = 0 as teste_sem_assinatura,
         p.max_assentos, p.max_canais, p.teto_ia_usd_cents, p.teto_ia_teste_usd_cents
    into v
    from public.cobranca_assinaturas a
    join public.cobranca_planos p on p.id = a.plano_id
   where a.organization_id = p_org;
  if not found then
    return null;
  end if;
  return case p_recurso
    when 'assentos' then v.max_assentos
    when 'canais' then v.max_canais
    -- least() ignora nulo: sem teto de teste vale o do plano, e o contrário também.
    else case when v.teste_sem_assinatura
      then least(v.teto_ia_usd_cents, v.teto_ia_teste_usd_cents)
      else v.teto_ia_usd_cents end
  end;
end;
$$;

revoke execute on function public.fn_limite_do_plano(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_limite_do_plano(uuid, text) to service_role;

notify pgrst, 'reload schema';
