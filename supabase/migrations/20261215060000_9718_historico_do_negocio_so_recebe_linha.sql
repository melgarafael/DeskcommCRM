-- 9718 — o histórico do negócio (crm_lead_activities) é só-inclusão: ninguém TRUNCATE
--
-- manifest: revoga TRUNCATE em `public.crm_lead_activities` de todo papel que não
--   seja o dono, para a timeline do card ser append-only como a auditoria.

-- A timeline do card — o histórico de etapas, do dono, de origem e de atividades —
-- é um apêndice: quem move o card acrescenta a linha, nunca apaga. O dump
-- concedia `TRUNCATE` a `anon` e a `authenticated`, e o default ACL do
-- Supabase dá os três a `service_role` (e a qualquer papel que o operador
-- crie, com DML em `public`). `TRUNCATE` esvazia a tabela inteira, sem
-- passar por RLS nem por policy — é o mesmo defeito que a 0258 fechou em
-- `api_audit_log` e que a 9695 já tratou em outras tabelas de histórico.
--
-- Nenhum caminho do produto faz `TRUNCATE` em `crm_lead_activities`: a escrita
-- é INSERT pelos papéis do PostgREST (o rastro de captação, o movimento de
-- etapa, a atividade do negócio) e o dono. O único apagamento legítimo é a
-- cascata de LGPD, que é `security definer` do dono e não depende destes
-- grants. Então tirar o `TRUNCATE` de quem não é o dono não quebra nada.
--
-- A forma é a da 0525: não uma lista fixa de papéis, mas a regra — todo papel
-- com grant DIRETO de `TRUNCATE` na tabela, exceto o dono, perde o
-- privilégio. Idempotente (a segunda passada não acha ninguém) e
-- auto-curativa (o `update.sh` re-aplica e alcança o papel que o operador
-- criou). `INSERT`, `SELECT` e `UPDATE` ficam — a timeline continua legível e
-- gravável; o que some é só o esvaziar.

do $$
declare
  v_papel text;
begin
  for v_papel in
    select distinct case when a.grantee = 0 then 'public' else quote_ident(r.rolname) end
      from pg_class c
      cross join lateral aclexplode(c.relacl) a
      left join pg_roles r on r.oid = a.grantee
     where c.oid = 'public.crm_lead_activities'::regclass
       and a.grantee <> c.relowner
       and a.privilege_type in ('TRUNCATE')
  loop
    execute format('revoke truncate on table public.crm_lead_activities from %s', v_papel);
  end loop;
end
$$;

comment on table public.crm_lead_activities is
  'Timeline do negócio: apêndice só-inclusão (migration 9718 — TRUNCATE revogado de todo papel que não seja o dono, como a 0258 fez em api_audit_log). Quem move o card acrescenta a linha; o único apagamento legítimo é a cascata de LGPD, security definer do dono.';

notify pgrst, 'reload schema';
