-- manifest: **Um aviso por EPISÓDIO de queda, não um por transição (#5895).** O episódio era o próprio `status` (`channel_session_health.escalated_status`): cada transição (`FAILED → WORKING → SCAN_QR_CODE → FAILED`) achava uma assinatura diferente e INSERIA um item novo, e o `qr_rescan` do mesmo tropeço contava como um segundo problema — medido numa instalação real: 18 avisos em 52 minutos, 68 em um mês, para a MESMA conexão. Três colunas na linha de saúde para o episódio ter onde morar (a linha só tinha `status`, `escalated_status` e `updated_at`): `episode_started_at` (quando a conexão saiu de `WORKING`; nula = nenhum episódio aberto), `episode_drops` (quedas contadas dentro dele) e `episode_origin` (`'varredura'`/`'empurrao'`, quem o abriu — é o que impede a varredura de fechar um episódio que o provedor abriu, já que a conta seguir listada não prova que o NÚMERO voltou). O fim do episódio passa a ser 10 minutos SEGUIDOS em `WORKING`, medidos pelo `last_status_change_at` da sessão, que desde a #5522 só anda quando o status muda de fato. Backfill: o episódio JÁ aberto por uma linha antiga (`escalated_status` não nulo) nasce com o começo no `updated_at` dela e uma queda contada, para o item não ficar órfão de episódio depois da atualização. Nenhuma coluna existente muda de significado e nenhuma linha é apagada.
--
-- 9699 — UM AVISO POR EPISÓDIO DE QUEDA (#5895).
--
-- ─── O defeito, medido ──────────────────────────────────────────────────────
--
-- A conexão oscilou por 52 minutos e a Central recebeu 18 avisos do MESMO
-- número (68 em um mês). O episódio ERA o status: `avisoDaConexao` devolvia a
-- própria string do status como episódio, então `FAILED` e depois
-- `SCAN_QR_CODE` eram "episódios diferentes" e cada um INSERIA um item. O
-- `escalated_status` já fazia "uma vez por episódio"; o problema era a
-- definição de episódio — ele fechava na PRIMEIRA volta a `WORKING`, e o
-- `qr_rescan`/`channel_number_alert` do mesmo tropeço contavam separado.
--
-- ─── O episódio, agora ─────────────────────────────────────────────────────
--
-- Começa quando a conexão SAI de `WORKING` e termina quando ela completa dez
-- minutos SEGUIDOS em `WORKING`. Dentro dele, cada nova queda ATUALIZA o item
-- aberto (estado atual e "N quedas desde HH:MM") em vez de inserir outro.
--
-- O relógio é o `channel_sessions.last_status_change_at` — desde a #5522 ele
-- só anda quando o status muda DE FATO, então um laço de reconexão do WAHA
-- (~180 eventos em 1h35) não rejuvenesce a janela. Quem fecha é a varredura de
-- 5 em 5 minutos: depois do `WORKING` a sessão emudece, e não existe evento
-- dizendo "já faz dez minutos". Na prática o item fecha entre 10 e 15 minutos
-- depois da volta.
--
-- ─── Por que COLUNAS, e não um campo em `escalated_status` ──────────────────
--
-- Porque "3 quedas desde 13:19" precisa de dois números e um instante, e a
-- linha não tinha onde guardá-los. Empacotar tudo numa string
-- (`EPISODIO:<início>:<n>:<origem>`) faria todo leitor de `escalated_status`
-- — inclusive as telas e as migrações de dados — passar a interpretar um
-- protocolo implícito, e o primeiro que comparasse por igualdade erraria em
-- silêncio. As três colunas são nulas/zero por padrão: linha antiga continua
-- válida, e quem não lê o episódio não muda de comportamento.
--
-- `episode_origin` existe porque a autoridade sobre o FECHAMENTO depende de
-- quem abriu: o empurrão do provedor fala do NÚMERO, a varredura fala da
-- CREDENCIAL e da conta. Um número suspenso continua aparecendo na lista de
-- contas — a varredura via `WORKING` e fechava, em ≤5 min, o crítico que o
-- provedor tinha aberto com o número ainda suspenso. Enquanto o episódio
-- estiver aberto, essa marca sobrevive: sem ela, a primeira volta a `WORKING`
-- apagaria a única pista de quem era a autoridade.
--
-- Reaplicável: `add column if not exists`, constraint com `drop ... if exists`
-- antes, e backfill que só age em linha ainda não preenchida.

alter table public.channel_session_health
  add column if not exists episode_started_at timestamptz,
  add column if not exists episode_drops integer not null default 0,
  add column if not exists episode_origin text;

comment on column public.channel_session_health.episode_started_at is
  'Quando a conexão saiu de WORKING — o começo do episódio de queda. Nulo = nenhum episódio aberto (e é o estado de toda linha que nunca avisou).';

comment on column public.channel_session_health.episode_drops is
  'Quedas contadas dentro do episódio aberto; a primeira queda é 1. Zero fora de episódio e no aviso do número de pé com defeito, que não é queda.';

comment on column public.channel_session_health.episode_origin is
  'Quem abriu o episódio: varredura (o vigia que pergunta) ou empurrao (evento do provedor). A varredura não fecha o que o empurrão abriu.';

-- Vocabulário FECHADO, com nome próprio para o `drop` achar a constraint na
-- reaplicação. Nenhuma linha existente tem valor aqui (a coluna nasce nula).
-- `drop` e `add` no MESMO bloco: o `update.sh` reaplica o baseline sem
-- ON_ERROR_STOP e em autocommit, e soltos um `add` que falhasse deixaria a
-- coluna sem a regra.
do $episodio_origem$
begin
  alter table public.channel_session_health
    drop constraint if exists channel_session_health_episode_origin_check;
  alter table public.channel_session_health
    add constraint channel_session_health_episode_origin_check
    check (episode_origin is null or episode_origin in ('varredura', 'empurrao'));
end
$episodio_origem$;

-- Backfill do episódio JÁ ABERTO. Sem ele, a linha que estava avisando antes
-- desta migration ficaria com `escalated_status` preenchido e sem episódio: o
-- código a adotaria com o começo de AGORA (perdendo a hora real da queda) e a
-- contagem começaria do zero, o que faria a primeira queda seguinte a contar
-- como "1" em cima de um item que já estava aberto. O começo sai do
-- `updated_at` (o último carimbo que a linha tem) e a origem, do prefixo
-- `PUSH:` que o empurrão já gravava.
update public.channel_session_health
   set episode_started_at = coalesce(episode_started_at, updated_at),
       episode_drops = greatest(episode_drops, 1),
       episode_origin = coalesce(
         episode_origin,
         case when escalated_status like 'PUSH:%' then 'empurrao' else 'varredura' end
       )
 where escalated_status is not null
   and (episode_started_at is null or episode_drops = 0 or episode_origin is null);
