-- manifest: **O pedido LGPD ganha a marca de execução que separa a passada que parou na trava da reinstalação recente da que já executou (#6741, opção B).** `lgpd_requests.execucao_iniciada_em timestamptz` é coluna nullable, gravada pelo worker de anonimização DEPOIS da trava da reinstalação recente e ANTES do primeiro efeito colateral (`desconectarNuvemshop`/`anonimizarPedidosDaNuvemshop`); a passada que para na trava não a grava. A recusa confere a coluna nula no `where` do update. Pedidos anteriores à coluna que podem ter executado recebem a marca no backfill desta migration (uma vez, só quando a coluna nasce); nulos de propósito são os novos que pararam na trava. Espelho idêntico no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon.

-- A MARCA É COLUNA, NÃO CHAVE DE `request_payload` (#6741).
--
-- O worker e as rotas reescrevem `request_payload` por leitura-modificação-
-- escrita (art. 12.º, aprovação, aviso da recusa, catch do worker). Uma chave
-- poderia ser sobrescrita por uma escrita concorrente com o payload lido antes
-- dela — apagando a prova de execução — e o payload vem de webhook externo,
-- onde ninguém deveria poder escolher a marca. A coluna só é escrita pelo
-- worker, depois da trava, no mesmo update que antecede qualquer efeito; não
-- existe rota nem caminho que a zere. Onde do update de recusa usa
-- `execucao_iniciada_em is null`, fato atômico no banco.
--
-- Backfill conservador dos pedidos anteriores à coluna: quem já tinha
-- tentativa (`attempts > 0`) ou saiu de `received` pode ter executado uma
-- passada antes de a marca existir; fica marcado e NÃO é recusável. Pedido em
-- `received` com `attempts = 0` nunca executou (todo efeito vem depois do
-- claim, que soma 1). O bloco roda de novo a cada `baseline.sql`, mas o
-- backfill só acontece quando a coluna nasce (`if not exists` em
-- information_schema.columns): um pedido novo que pare na trava depois da
-- migration permanece nulo.

do $$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'lgpd_requests'
       and column_name = 'execucao_iniciada_em'
  ) then
    alter table public.lgpd_requests
      add column execucao_iniciada_em timestamptz;

    update public.lgpd_requests
       set execucao_iniciada_em = coalesce(updated_at, received_at)
     where execucao_iniciada_em is null
       and (attempts > 0 or status <> 'received');
  end if;
end $$;

comment on column public.lgpd_requests.execucao_iniciada_em is
  'Instante da passada do worker que cruzou a trava da reinstalação recente e vai iniciar efeitos colaterais (#6741). Nulo = nenhuma passada executou; a recusa do pending_review da trava exige nulo.';
