-- manifest: **«Não quer ofertas» é a recusa de marketing em `contacts.consent.marketing`, separada do bloqueio total (#6433, fatia 1).** A palavra isolada (STOP/PARAR/SAIR) respondida a uma mensagem PROVADA de fluxo de follow-up de Marketing grava a mesma recusa de marketing que o «sem interesse» já usa (`registrarSemInteresse`, origem `conversa_de_marketing`): `{ granted: false, declined_at, motivo: "sem_interesse", origem: "conversa_de_marketing" }`, lida por `recusaRegistrada` e desfazível na aba LGPD. Corta os fluxos de follow-up marcados como Marketing (e os sem marcação, que seguem o padrão seguro) e mantém os fluxos de Serviço (categoria Utilidade na Meta); o bloqueio total de hoje (`is_blocked`) continua como o outro estado. `followup_flow_pointers.categoria text not null default 'marketing'` (CHECK `marketing|servico`) marca cada fluxo; fluxo antigo sem a coluna preenchida nasce `'marketing'`, o lado seguro para quem não quer ofertas. Sem coluna nova em `contacts`. O botão de opt-out da Meta e a classificação herdada da categoria do modelo aprovado ficam para as próximas fatias. Idempotente (`add column if not exists`, constraint com `duplicate_object`), sem backfill: o default é o comportamento de hoje. Espelho no apêndice do `supabase/baseline.sql`, ACIMA do bloco da VARREDURA anon; `MANIFEST.md` é histórico e não recebe linha.

alter table public.followup_flow_pointers
  add column if not exists categoria text not null default 'marketing';

do $$ begin
  alter table public.followup_flow_pointers
    add constraint followup_flow_pointers_categoria_check
    check (categoria in ('marketing', 'servico'));
exception when duplicate_object then null; end $$;

comment on column public.followup_flow_pointers.categoria is
  'Categoria declarada do fluxo de follow-up (#6433): marketing (padrão seguro para fluxo sem marcação) ou servico. Quem tem recusa de marketing em contacts.consent.marketing não entra nem permanece em fluxo de marketing.';

notify pgrst, 'reload schema';
