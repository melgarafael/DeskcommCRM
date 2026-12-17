-- manifest: **«Não quer ofertas» vira estado de consentimento do contato, separado do bloqueio total (#6433, fatia 1).** `contacts.nao_quer_ofertas boolean not null default false` guarda a recusa de marketing: corta os fluxos de follow-up marcados como Marketing (e os sem marcação, que seguem o padrão seguro) e mantém os fluxos de Serviço (categoria Utilidade na Meta) e as demais mensagens de serviço. O bloqueio total de hoje (`is_blocked`) continua como o outro estado. `followup_flow_pointers.categoria text not null default 'marketing'` (CHECK `marketing|servico`) marca cada fluxo; fluxo antigo sem a coluna preenchida nasce `'marketing'`, o lado seguro para quem não quer ofertas. O botão de opt-out da Meta e a classificação herdada da categoria do modelo aprovado ficam para as próximas fatias. Idempotente (`add column if not exists`, constraint com `duplicate_object`), sem backfill: os dois defaults são o comportamento de hoje. Espelho no apêndice do `supabase/baseline.sql`, ACIMA do bloco da VARREDURA anon; `MANIFEST.md` é histórico e não recebe linha.

alter table public.contacts
  add column if not exists nao_quer_ofertas boolean not null default false;

comment on column public.contacts.nao_quer_ofertas is
  'Contato pediu para não receber ofertas (#6433): corta fluxos e modelos de Marketing e mantém confirmações e lembretes de Serviço. O bloqueio total (is_blocked) continua sendo o outro estado. Quem marcou/quando fica na auditoria.';

alter table public.followup_flow_pointers
  add column if not exists categoria text not null default 'marketing';

do $$ begin
  alter table public.followup_flow_pointers
    add constraint followup_flow_pointers_categoria_check
    check (categoria in ('marketing', 'servico'));
exception when duplicate_object then null; end $$;

comment on column public.followup_flow_pointers.categoria is
  'Categoria declarada do fluxo de follow-up (#6433): marketing (padrão seguro para fluxo sem marcação) ou servico. Quem tem contacts.nao_quer_ofertas não entra nem permanece em fluxo de marketing.';

notify pgrst, 'reload schema';
