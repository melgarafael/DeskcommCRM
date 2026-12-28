-- manifest: **A campanha pode variar a espera entre as mensagens (A27).** `campaigns` ganha `intervalo_max_segundos`: com ele e o `intervalo_segundos` (o mínimo), cada envio espera um tempo entre os dois, em vez de sempre o mesmo. Vazio = intervalo fixo, como hoje. Só acrescenta uma coluna opcional e uma restrição de sanidade; nenhum dado existente muda.
--
-- A restrição: o máximo só existe com o mínimo e nunca fica abaixo dele. A faixa é a do mínimo
-- (1 a 86400 s). A espera de cada envio é calculada no código (`esperaDestaVez`,
-- `lib/campanhas/ritmo.ts`), fixa por envio.
alter table public.campaigns add column if not exists intervalo_max_segundos integer;
alter table public.campaigns drop constraint if exists campaigns_intervalo_max_check;
alter table public.campaigns add constraint campaigns_intervalo_max_check check (
  intervalo_max_segundos is null
  or (intervalo_segundos is not null
      and intervalo_max_segundos between 1 and 86400
      and intervalo_max_segundos >= intervalo_segundos)
);
