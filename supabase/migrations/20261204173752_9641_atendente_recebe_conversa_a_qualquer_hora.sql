-- manifest: **O atendente pode receber conversa online a qualquer hora, sem depender da jornada que publicou para a Agenda (`attendant_availability.online_any_time`, default false).** A jornada de cada pessoa é uma só e serve a dois assuntos diferentes: as visitas presenciais da Agenda e o roteamento das conversas (rodízio e passagem da IA para a equipe). Quem atende cliente por mensagem fora do expediente das visitas ficava de fora do rodízio às 22h. A coluna é aditiva e o padrão (false) mantém o comportamento de sempre; a conferência atômica `fn_channel_routing_claim` nunca olhou a janela de horário, então não muda.

alter table public.attendant_availability
  add column if not exists online_any_time boolean not null default false;

comment on column public.attendant_availability.online_any_time is
  'true = o roteamento (rodízio e passagem da IA) ignora a jornada `schedule` desta pessoa: ela recebe conversa online a qualquer hora, desde que a chave is_available esteja ligada. A jornada continua valendo para a Agenda (visitas). false (padrão) = o roteamento segue a jornada (A29 parte 2).';

-- Ligar ou desligar "A qualquer hora" muda quem pode receber, como mudar `schedule`:
-- a chave acorda o rodízio (sem isto, a conversa que voltou à fila esperava o
-- backoff de até 15 min).
drop trigger if exists trg_routing_availability_changed on public.attendant_availability;
create trigger trg_routing_availability_changed after insert or update of is_available,capacity,capacity_unlimited,online_any_time,schedule on public.attendant_availability
 for each row execute function public.fn_routing_availability_changed();
