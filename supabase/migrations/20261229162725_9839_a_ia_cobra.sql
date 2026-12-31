-- manifest: **A IA cobra na conversa (ADR-0009, Entrega 4).** `pagamento_recebimentos` ganha a situação `sugerida` (a IA propôs e a equipe decide), o agente que pediu e a proposta cobrada. `ai_agents` ganha o freio: depois de cancelamentos seguidos da equipe, o agente só sugere até alguém religar. Só colunas anuláveis e um valor a mais no CHECK.

-- A situação `sugerida` (a IA propôs, ninguém criou no gateway) vai no CHECK.
do $situacoes_do_recebimento$
begin
  alter table public.pagamento_recebimentos
    drop constraint if exists pagamento_recebimentos_status_check;
  alter table public.pagamento_recebimentos
    add constraint pagamento_recebimentos_status_check check (
      status = any (array['pendente', 'paga', 'expirada', 'cancelada', 'estornada', 'criando', 'a_conferir', 'sugerida']::text[])
    );
end
$situacoes_do_recebimento$;

alter table public.pagamento_recebimentos
  add column if not exists criado_por_agente_id uuid,
  add column if not exists proposta_id uuid;

alter table public.ai_agents
  add column if not exists cobranca_freada_em timestamptz,
  add column if not exists cobranca_religada_em timestamptz;

do $a_ia_cobra$
begin
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_agente_fk') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_agente_fk
      foreign key (criado_por_agente_id) references public.ai_agents(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_proposta_fk') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_proposta_fk
      foreign key (proposta_id) references public.crm_proposals(id) on delete set null;
  end if;
end
$a_ia_cobra$;

create index if not exists pagamento_recebimentos_do_agente_idx
  on public.pagamento_recebimentos (criado_por_agente_id, cancelada_em)
  where criado_por_agente_id is not null;
create index if not exists pagamento_recebimentos_da_proposta_idx
  on public.pagamento_recebimentos (proposta_id)
  where proposta_id is not null;
-- Duas conversas do mesmo cliente ao mesmo tempo não criam duas cobranças da mesma proposta.
create unique index if not exists pagamento_recebimentos_proposta_aberta_uniq
  on public.pagamento_recebimentos (proposta_id)
  where proposta_id is not null and status in ('criando', 'pendente');
create index if not exists pagamento_recebimentos_sugeridas_idx
  on public.pagamento_recebimentos (created_at)
  where status = 'sugerida';

comment on column public.pagamento_recebimentos.criado_por_agente_id is
  'O agente de IA que pediu a cobrança. Com criado_por_user_id nulo, ela saiu sozinha: é a que conta para o freio.';
comment on column public.pagamento_recebimentos.proposta_id is
  'A proposta aceita cujo total esta cobrança cobra. Impede cobrar de novo o que já foi pago.';
comment on column public.ai_agents.cobranca_freada_em is
  'Desde quando este agente só sugere cobranças, porque a equipe cancelou várias dele. Nulo = cobra normalmente.';
comment on column public.ai_agents.cobranca_religada_em is
  'Quando um administrador deixou o agente voltar a cobrar. Só cancelamentos depois disto contam para o freio.';

notify pgrst, 'reload schema';
