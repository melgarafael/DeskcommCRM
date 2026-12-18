-- A AGENDA DOS COLEGAS NÃO LANÇA PARA QUEM NÃO É MEMBRO.
-- manifest: `fn_colegas_podem_mexer_na_agenda(p_org)` volta a NUNCA lançar: para quem não é membro de `p_org` devolve `false` antes de consultar a regra. O `raise 'caller_not_authorized_for_org'` continua só em `fn_regra_dos_colegas_na_agenda`, que a tela e a rota chamam. Espelho no baseline.
--
-- ─── POR QUÊ ───────────────────────────────────────────────────────────────
--
-- A 9650 (#5491) fez o helper booleano repassar para
-- `fn_regra_dos_colegas_na_agenda`, que recusa com 42501 quem não é membro da
-- organização do argumento. Só que o helper mora DENTRO das policies
-- `calendar_appointments_select` e `crm_tasks_select`:
--
--   ... or (organization_id in (select public.fn_user_org_ids())
--           and public.fn_colegas_podem_mexer_na_agenda(organization_id))
--
-- Hoje o AND é avaliado da esquerda para a direita com curto-circuito, então o
-- helper só roda para membro — não é explorável. Mas é frágil: se alguém
-- reordenar o predicado (ou o planner mudar a ordem), um SELECT de qualquer
-- usuário logado passaria a falhar com 42501 ao varrer linha de outra
-- organização. Antes da 9650 o helper nunca lançava.
--
-- Uma policy pergunta "esta linha passa?", e a resposta para quem não é da casa
-- é "não" — `false`, não exceção. A recusa barulhenta fica onde ela protege
-- alguma coisa: na função que devolve a regra e o setor de quem pede.
--
-- Sessão de serviço (auth.uid() nulo: rota interna, worker) segue passando,
-- como antes.
--
-- Idempotente (`create or replace`); o mesmo bloco está em `supabase/baseline.sql`.

create or replace function public.fn_colegas_podem_mexer_na_agenda(p_org uuid)
returns boolean language plpgsql stable security definer set search_path=public as $$
declare v_regra jsonb; v_modo text; v_setor uuid;
begin
 -- Quem não é da organização não passa — e a resposta é `false`, nunca exceção:
 -- esta função é avaliada dentro das policies de SELECT, e lançar ali derrubaria
 -- a leitura inteira em vez de só esconder a linha.
 if auth.uid() is not null and not public.fn_role_at_least(p_org,'viewer') then
  return false;
 end if;
 v_regra := public.fn_regra_dos_colegas_na_agenda(p_org);
 v_modo := v_regra->>'modo';
 if v_modo = 'todos' then return true; end if;
 if v_modo <> 'setores' then return false; end if;
 v_setor := (v_regra->>'setor')::uuid;
 -- Sem setor não se entra: quem não está em Equipe → Atendimento fica como com
 -- a opção desligada, que é o lado conservador da mesma frase.
 return v_setor is not null and (v_regra->'setores') ? v_setor::text;
end; $$;

revoke all on function public.fn_colegas_podem_mexer_na_agenda(uuid) from public,anon;
grant execute on function public.fn_colegas_podem_mexer_na_agenda(uuid) to authenticated,service_role;

comment on function public.fn_colegas_podem_mexer_na_agenda(uuid) is
  'A opção "Atendentes podem mexer na agenda dos colegas" (#978) nesta organização, respondida POR CHAMADOR desde a #5304: ausente ou true = todos; false = ninguém; {"modo":"setores","setores":[ids]} = só quem está num dos setores. As policies de calendar_appointments e crm_tasks e os núcleos leem esta função. Nunca lança: para quem não é membro da organização devolve false (migration 9654).';

notify pgrst, 'reload schema';
