-- manifest: **Conversa sem mensagem direta nunca perde o silêncio da IA, no banco.** O comentário do YouTube (#5756) nasce com `bot_silenced_until = 'infinity'` e `metadata.origem_da_conversa = 'comentario_do_youtube'`, mas três caminhos tiravam esse silêncio: Fechar (`fn_service_status` e o gatilho `trg_service_stamp_status` limpam quando `last_handoff_at` é null), Liberar (`fn_conversation_assign` limpa na RPC) e "IA com o dono" (grava null). Um gatilho `BEFORE INSERT OR UPDATE` em `conversations` mantém `'infinity'` em toda linha com a marca, qualquer que seja o caminho. Sem HTTP, só reescreve `NEW`. Idempotente.
-- ============================================================================
-- 9770 — CONVERSA SEM MENSAGEM DIRETA NUNCA PERDE O SILÊNCIO.
--
-- A definição é a MESMA de `conversaSemMensagemDireta`
-- (`lib/inbox/travas-do-composer.ts`): `metadata.origem_da_conversa =
-- 'comentario_do_youtube'`, e nada mais. Hoje só a ingestão do comentário
-- (`lib/channels/social/ingest.ts`) grava essa marca.
--
-- Por que gatilho, e não ajustar as funções: o silêncio era limpo em QUATRO
-- lugares (`fn_service_status`, `trg_service_stamp_status`,
-- `fn_conversation_assign`, a rota "IA com o dono"), e qualquer UPDATE futuro
-- vira o quinto. O gatilho é a única porta por onde todos passam.
--
-- Ordem: gatilhos BEFORE da mesma tabela disparam por ordem alfabética do nome.
-- `trg_silencio_*` vem DEPOIS de `trg_service_stamp_status` (que limpa o
-- silêncio ao fechar), então a decisão final sobre a coluna é desta função.
--
-- A saída deliberada: a linha que PERDE a marca no mesmo UPDATE (por exemplo,
-- uma conversa marcada por engano que alguém corrige) não casa o WHEN, e o
-- silêncio pode sair junto. O gatilho prende a marca ao silêncio, não a linha.
--
-- Sem `security definer`: a função só reescreve `NEW`, não lê tabela nenhuma.
-- `search_path` vazio porque o corpo não nomeia objeto. Ninguém a chama por
-- RPC (o disparo do gatilho não consulta EXECUTE), então EXECUTE sai das duas
-- origens (PUBLIC e o grant direto a anon do ALTER DEFAULT PRIVILEGES) e de
-- authenticated.

create or replace function public.fn_conversa_sem_mensagem_direta_fica_calada()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $f$
begin
  new.bot_silenced_until := 'infinity'::timestamptz;
  return new;
end
$f$;

revoke execute on function public.fn_conversa_sem_mensagem_direta_fica_calada() from public, anon, authenticated;

drop trigger if exists trg_silencio_da_conversa_sem_mensagem_direta on public.conversations;
create trigger trg_silencio_da_conversa_sem_mensagem_direta
  before insert or update on public.conversations
  for each row
  when (new.metadata ->> 'origem_da_conversa' = 'comentario_do_youtube'
        and new.bot_silenced_until is distinct from 'infinity'::timestamptz)
  execute function public.fn_conversa_sem_mensagem_direta_fica_calada();

-- Cura o que já perdeu o silêncio entre a 9769 e esta (o UPDATE dispara o
-- gatilho acima; o filtro só existe para não tocar linha que já está certa).
update public.conversations
   set bot_silenced_until = 'infinity'::timestamptz
 where metadata ->> 'origem_da_conversa' = 'comentario_do_youtube'
   and bot_silenced_until is distinct from 'infinity'::timestamptz;
