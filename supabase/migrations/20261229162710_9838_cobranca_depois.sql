-- manifest: **O depois da cobrança na conversa (ADR-0009, Entrega 2).** `pagamento_recebimentos` ganha até quando a cobrança vale, quanto foi devolvido, e quem deu a baixa à mão e por quê (código fechado, sem texto livre). A conferência periódica passa a reler também as vencidas. Só colunas anuláveis: a imagem anterior continua gravando.

alter table public.pagamento_recebimentos
  add column if not exists valida_ate date,
  add column if not exists valor_devolvido_cents bigint,
  add column if not exists baixa_motivo text,
  add column if not exists baixado_por_user_id uuid;

do $depois_da_cobranca$
begin
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_baixador_fk') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_baixador_fk
      foreign key (baixado_por_user_id) references auth.users(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_baixa_motivo_check') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_baixa_motivo_check
      check (baixa_motivo = any (array['recebido_por_fora', 'conferido_na_conta', 'combinado_com_cliente']::text[]));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_devolvido_check') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_devolvido_check
      check (valor_devolvido_cents is null or valor_devolvido_cents >= 0);
  end if;
end
$depois_da_cobranca$;

create index if not exists pagamento_recebimentos_vencidas_idx
  on public.pagamento_recebimentos (gateway_id, conferida_em nulls first)
  where gateway_id is not null and status = 'expirada';

comment on column public.pagamento_recebimentos.valida_ate is
  'Último dia em que a cobrança aceita pagamento, no fuso da empresa. Nulo = não vence sozinha. `expirada` só depois de apagada no gateway.';
comment on column public.pagamento_recebimentos.baixa_motivo is
  'Por que uma pessoa deu a cobrança como paga à mão (prova = baixa_manual). Código fechado: texto livre guardaria dado do cliente.';

notify pgrst, 'reload schema';
