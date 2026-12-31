-- manifest: **A busca do Inbox passa a usar o `idx_messages_body_trgm` — e, para isso, o casamento de texto sai de dentro da RLS.** Medido num Postgres descartável (pg15) com o baseline e 200.000 mensagens em 5.000 conversas de uma organização, como `authenticated`: a consulta que `lib/inbox/busca-em-mensagens.ts` montava lia as 200.000 linhas num `Seq Scan` (197.753 avaliações da política de `conversations`) e custava **2.110 ms** (mediana de 3 execuções; 2.076–2.200) para devolver 3; o MESMO SQL como dono da tabela é `Bitmap Index Scan on idx_messages_body_trgm` em **0,42 ms**. Criar o índice sozinho não muda o plano sob RLS: `ilike`, `like` e regex **não são `leakproof`**, e o planejador só pode empurrar para o índice uma condição `leakproof` antes de avaliar a política — senão uma mensagem de erro de expressão revelaria dado de outra organização (medido: com o índice criado e `analyze` feito, uma policy `organization_id = <org>`, ela própria `leakproof`, ainda deixa o plano em `Seq Scan` com 199.997 linhas removidas; a policy `true`, que não gera qual de segurança, volta ao `Bitmap Index Scan` em 0,20 ms; e a igualdade de uuid, que É `leakproof`, continua usando índice sob a mesma RLS). Daí `fn_mensagens_da_busca(p_org, p_termo, p_limite)` — `security definer`, `stable`, `set search_path = ''` —, que confere a organização contra `fn_user_org_ids()` (quem chega com sessão e não é membro recebe **zero** linha), repete o filtro de organização e as regras de hoje (`revoked_at is null`, `metadata->>crm_hidden_at is null`) e devolve **só ids**, do mais recente para o mais antigo sob o teto; o módulo relê as linhas com o client da SESSÃO por `id in (...)` e igualdade de uuid é `leakproof`, então a RLS continua decidindo o que a pessoa vê. Resultado no mesmo conjunto e no mesmo papel: **4,3 ms** (mediana de 5; 4,2–6,7) no termo raro, contra 2.110 ms — e **39,2 ms** no termo que casa 10% (`%pedido%`), contra 2.077 ms; a função sozinha é 0,04 ms de GIN (`Bitmap Index Scan on idx_messages_body_trgm`, 3 linhas) e o resto é a leitura por id sob RLS. É o mesmo molde de `fn_contatos_da_busca` (#4326, migration 9421). Fora desta fatia: a policy de `messages` não muda. **Correção do item 1 do parecer de 28/11:** o recorte de visibilidade passou para DENTRO da função, ANTES do `limit` — antes, as `p_limite` mensagens mais novas que casavam o termo eram cortadas na ORGANIZAÇÃO inteira e só a releitura aplicava a RLS, então uma atendente restrita recebia zero quando as mais novas estavam em conversas que ela não abre. A função não ganha régua nova: chama `fn_can_view_conversation(organization_id, assigned_to_user_id)` (a escada de `conversations_select`) mais as duas disjunções ADITIVAS que a policy já tinha (participante e setor); a releitura por `id in (...)` continua sob RLS — nenhuma visibilidade é ampliada.

-- 9644 — a busca do Inbox usa o índice de trigrama (#1355, fatia 1, item 1 do
-- parecer de 14/11).
--
-- ═══ O DEFEITO MEDIDO ═══
--
-- Baseline aplicado num Postgres descartável (pg15), 200.000 mensagens em 5.000
-- conversas de UMA organização (heap de 49 MB, GIN de 24 MB), um `manager`
-- membro — a consulta que o módulo monta, com a MESMA predicate da rota,
-- rodando como `authenticated` sob RLS:
--
--   Limit
--     ->  Sort  (Sort Key: sent_at DESC)
--           ->  Seq Scan on messages
--                 Filter: (revoked_at IS NULL) AND (organization_id = …)
--                         AND (fn_is_platform_admin() OR (SubPlan 17))
--                         AND (body ~~* '%tangerina%') AND …
--                 Rows Removed by Filter: 199.997
--                 SubPlan 17 -> Index Scan using conversations_pkey
--                               loops=197.753        Execution Time: 2.110 ms
--
--   o MESMO SQL como dono da tabela (fora da RLS):
--     Limit -> Sort -> Bitmap Heap Scan on messages
--                        -> Bitmap Index Scan on idx_messages_body_trgm
--                                                Execution Time: 0,42 ms
--
--   a função, já no caminho do módulo (authenticated):  4,3 ms (mediana de 5)
--   termo que casa 10% (`%pedido%`):  2.077 ms antes  ->  39,2 ms depois
--   a função sozinha (o GIN):                           0,04 ms
--
-- O custo não é a varredura: são as 197.753 avaliações da POLICY, uma por linha
-- candidata — a busca paga a visibilidade de TODA a organização para devolver 3
-- mensagens.

-- ═══ POR QUE O ÍNDICE SOZINHO NÃO RESOLVE ═══
--
-- `ilike`, `like` e regex NÃO são `leakproof` (pg_proc.proleakproof = false em
-- texticlike/textlike/texticregexeq/textregexeq, e nos operadores de similaridade
-- do pg_trgm). Com RLS ligada na tabela, o planejador só pode empurrar para o
-- índice uma condição `leakproof` antes de avaliar a política — senão uma
-- mensagem de erro de expressão (`division by zero`, cast inválido) revelaria
-- dado de outra organização. Medido, nesta mesma base, com o índice no lugar:
--
--   policy `organization_id = <org>` (ela própria leakproof)
--     ->  Parallel Seq Scan, Rows Removed by Filter: 66.666 por worker, 86,7 ms
--   policy `true` (nenhum qual de segurança gerado)
--     ->  Bitmap Index Scan on idx_messages_body_trgm, 0,20 ms
--   `where conversation_id = <uuid>` como `authenticated` (igualdade de uuid é
--   leakproof)
--     ->  Index Scan using idx_messages_conversation_sent
--
-- Ou seja: o índice está certo; o caminho até ele é que está tapado. Nenhuma
-- variante de índice de trigrama conserta isso — todos os operadores que o
-- `gin_trgm_ops` atende são não-leakproof.

-- ═══ O CONSERTO: O CASAMENTO DE TEXTO SAI DE DENTRO DA POLÍTICA ═══
--
-- A função é `security definer` (dono `postgres`, que não passa por RLS) e:
--
--   · confere `p_org in (select public.fn_user_org_ids())` para quem chega com
--     sessão — a MESMA fonte que a política usa. Organização em que a pessoa
--     não é membro devolve ZERO linhas, nunca erro: a ausência é a resposta.
--     Sem `auth.uid()` (service role, worker, turno do agente), não gateia: a
--     mesma régua de `fn_conversation_assign` e de `fn_contatos_da_busca`;
--   · repete o filtro de organização (bypass de RLS sem `where` seria
--     vazamento) e as regras de hoje: `revoked_at is null` e
--     `metadata->>crm_hidden_at is null` — o fio não mostra essas mensagens, e
--     a busca não pode devolvê-las pela porta dos fundos;
--   · devolve SÓ ids, do mais recente para o mais antigo (`sent_at desc` sob o
--     teto). O módulo continua lendo as linhas com o cliente da SESSÃO, por
--     `id in (...)`: igualdade de uuid é `leakproof`, e é a RLS que decide o
--     que aquela pessoa enxerga. A releitura é a segunda barreira, não a
--     primeira.
--
-- ═══ O RECORTE DE VISIBILIDADE VEM ANTES DO `limit` (parecer de 28/11, item 1) ═══
--
-- A primeira versão cortava em `limit v_limite` as mensagens da ORGANIZAÇÃO
-- inteira e só depois a RLS era aplicada, na releitura. Medido por quem
-- revisou, em 22/11: quando as `p_limite` (150) mensagens mais novas que casam
-- o termo estão em conversas que a atendente não abre, `select` direto devolve
-- 1 e a função devolvia 0 — a busca dela voltava vazia mesmo havendo mensagem
-- visível. O recorte por pessoa tem de acontecer DENTRO da função, antes do
-- teto, e é o que este bloco faz.
--
-- A régua NÃO é escrita de novo: `public.fn_can_view_conversation(organization_id,
-- assigned_to_user_id)` é a escada de `conversations_select` (organização,
-- papel viewer/manager/admin, responsável e `visibility_mode`), e as duas
-- disjunções ADITIVAS que a policy ganhou depois — participante
-- (`conversation_participants`, 0661) e setor (`fn_conversation_sector_scope()`,
-- 9214) — vêm junto porque a busca tem de devolver o que a policy deixa abrir,
-- nem mais nem menos. Admin de plataforma já entra pelo primeiro degrau de
-- `fn_can_view_conversation`.
--
-- O teto `p_limite` continua valendo — agora sobre as mensagens VISÍVEIS, que
-- é a única leitura em que ele significa "as N mais recentes que esta pessoa
-- pode abrir".
--
-- ═══ O QUE NÃO MUDA ═══
--
-- A policy de `messages` (0035/0726) fica como está. O termo chega no mesmo
-- formato de antes (o módulo troca `*` por `%`, como o PostgREST fazia no
-- `ilike`), `%` e `_` digitados continuam escapados com `\`, e o teto de
-- conversas (40) não muda. A assinatura `(uuid, text, integer)` e os
-- `grant`/`revoke` também não.

create or replace function public.fn_mensagens_da_busca(
  p_org uuid,
  p_termo text default null,
  p_limite integer default 200
) returns table (message_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limite integer := greatest(1, least(coalesce(p_limite, 200), 1000));
  v_padrao text;
begin
  if p_org is null or coalesce(p_termo, '') = '' then
    return;
  end if;
  -- Pertencer à organização é condição de ENTRADA, não filtro de saída: quem
  -- tem sessão e não é membro não recebe linha nenhuma (fail closed).
  if auth.uid() is not null and p_org not in (select public.fn_user_org_ids()) then
    return;
  end if;
  v_padrao := '%' || p_termo || '%';
  return query
    select m.id
      from public.messages m
     where m.organization_id = p_org
       and m.body ilike v_padrao
       and m.revoked_at is null
       and m.metadata->>'crm_hidden_at' is null
       -- ─── O RECORTE, ANTES DO TETO ─────────────────────────────────────
       -- Só passa a mensagem cuja conversa quem chama pode abrir. Sem sessão
       -- (`auth.uid()` nulo: service role, worker, MCP) não há pessoa a
       -- recortar e a régua é a de antes. Com sessão, é a escada de
       -- `conversations_select`: `fn_can_view_conversation` (organização,
       -- papel, responsável, `visibility_mode`) + participante + setor.
       and (
         auth.uid() is null
         or exists (
           select 1
             from public.conversations c
            where c.id = m.conversation_id
              and c.organization_id = p_org
              and (
                public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)
                or (
                  c.sector_id is not null
                  and (c.organization_id, c.sector_id) in (
                       select s.organization_id, s.sector_id
                         from public.fn_conversation_sector_scope() s
                     )
                  and not exists (
                       select 1 from public.contacts pc
                        where pc.id = c.contact_id
                          and pc.organization_id = c.organization_id
                          and pc.is_personal
                     )
                )
                or exists (
                  select 1
                    from public.conversation_participants cp
                   where cp.conversation_id = c.id
                     and cp.organization_id = c.organization_id
                     and cp.user_id = auth.uid()
                     and cp.left_at is null
                     and not exists (
                       select 1 from public.contacts pc
                        where pc.id = c.contact_id
                          and pc.organization_id = c.organization_id
                          and pc.is_personal
                     )
                )
              )
         )
       )
     order by m.sent_at desc
     limit v_limite;
end;
$$;

revoke all on function public.fn_mensagens_da_busca(uuid, text, integer) from public, anon;
grant execute on function public.fn_mensagens_da_busca(uuid, text, integer) to authenticated, service_role;

comment on function public.fn_mensagens_da_busca(uuid, text, integer) is
  'Ids das mensagens que casam a busca do Inbox (substring no corpo, sem revogada e sem oculta) e cuja conversa quem chama pode abrir — a mesma régua de conversations_select, aplicada ANTES do teto de linhas. Existe porque ilike não é leakproof e a RLS de messages impedia o uso do idx_messages_body_trgm: o casamento roda aqui, a leitura final continua sob RLS (#1355, fatia 1, item 1 do parecer de 28/11).';

notify pgrst, 'reload schema';
