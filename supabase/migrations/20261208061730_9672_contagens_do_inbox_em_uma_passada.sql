-- manifest: função `public.fn_inbox_contagens` — as seis contagens das abas do Inbox numa varredura só (#4325)
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
-- `GET /api/v1/conversations/counts` fazia SEIS leituras da tabela
-- `conversations` por requisição (fila, automático, minhas, todas, fechadas,
-- arquivadas), cada uma com o seu `where` e cada uma avaliando
-- `comando_da_conversa(c)` linha a linha nas duas primeiras. Cada leitura varre
-- o conjunto que casa — e "todas", "fechadas" e "arquivadas" crescem com o
-- histórico inteiro. A rota roda a cada 30 s em todas as telas, para toda
-- pessoa logada (issue #4325, causa 1).
--
-- ─── O desenho ───────────────────────────────────────────────────────────────
-- Uma varredura só, com `count(*) filter (where …)` por aba, devolvendo os seis
-- números num jsonb. `grouping sets ((), (sector_id))` acrescenta o mapa por
-- fila do seletor (#3876) na MESMA varredura: o mapa é a contagem da Fila
-- recortada por setor, e recortar por setor custa agrupar, não varrer de novo.
--
-- `comando_da_conversa` é `stable security definer` e o Postgres não faz inline:
-- avaliá-la em cada `count` custava N avaliações por linha. Aqui ela é avaliada
-- UMA vez por linha, e só nas linhas que o pré-filtro do comando não recusa —
-- `case when <pré-filtro> then comando_da_conversa(c) end`, que o CASE
-- curto-circuita. O pré-filtro em si continua sendo decisão do TypeScript
-- (`preFiltroDoComando`): a função recebe o booleano e as listas de status.
--
-- ─── O que NÃO vem para o SQL ────────────────────────────────────────────────
-- As RÉGUAS ficam onde já estavam. Esta função recebe o resultado delas, não as
-- reimplementa:
--
--   * contatos pessoais, pessoais visíveis e canais desativados chegam como
--     listas de id (`p_pessoais`, `p_pessoais_visiveis`, `p_desativados`);
--   * o pré-filtro do comando chega como booleano + lista de status encerrados;
--   * `CONVERSATION_TERMINAL_STATUSES` chega como lista.
--
-- Assim os números são os MESMOS por construção: a função aplica exatamente os
-- ids e as listas que a rota já calculava. Uma segunda régua de "quem é pessoal"
-- em SQL divergiria da primeira no dia em que a primeira mudasse.
--
-- O MARCADOR (etiqueta) é o caso declarado de fora: `aplicarMarcadores` monta um
-- `or=` sobre duas caixas (`conversations.tags` e o campo calculado
-- `tags_do_contato`), e reescrever essa árvore em SQL criaria a segunda régua
-- que aquele módulo existe para impedir. Com etiqueta escolhida a rota continua
-- no caminho antigo — decisão da própria issue, e o mesmo número nos dois
-- caminhos é provado por teste.
--
-- ─── RLS ─────────────────────────────────────────────────────────────────────
-- `security invoker`: a varredura passa pela policy `conversations_select`, como
-- a rota user-scoped de hoje. Um `agent` em modo `own*` recebe o próprio escopo;
-- duas organizações não se misturam. `p_org` só ESTREITA o que a RLS já libera —
-- nenhum parâmetro amplia visibilidade (lista de ids pessoais é exclusão; a de
-- pessoais visíveis já vem filtrada pelo dono).
--
-- ─── Teto das pastas de histórico ────────────────────────────────────────────
-- `fechadas` e `arquivadas` param em `p_teto - 1` (99) com o sinalizador
-- `*_truncada`, byte a byte o que `placarDasLinhas` faz com as cem linhas do
-- caminho antigo (#4451): no teto o badge diz "99+", e abaixo dele o número é
-- exato — inclusive o zero da pasta vazia, que `count: 'planned'` não sabia dar.
create or replace function public.fn_inbox_contagens(
  p_org uuid,
  p_canal uuid default null,
  p_setor uuid default null,
  p_atendente uuid default null,
  p_so_nao_lidas boolean default false,
  p_usuario uuid default null,
  p_participadas uuid[] default '{}',
  p_comandos text[] default '{}',
  p_prefiltro boolean default true,
  p_encerrados text[] default '{closed,archived,resolved}',
  p_terminais text[] default '{closed,archived}',
  p_desativados uuid[] default '{}',
  p_pessoais uuid[] default '{}',
  p_pessoais_visiveis uuid[] default '{}',
  p_setores uuid[] default '{}',
  p_teto integer default 100
) returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
with base as materialized (
  select
    c.status,
    c.assigned_to_user_id,
    c.sector_id,
    coalesce(c.contact_id = any(p_pessoais_visiveis), false) as pessoal_proprio,
    coalesce(c.contact_id = any(p_pessoais), false) as pessoal_excluida,
    -- O pré-filtro do comando (#4325, item 1): condição NECESSÁRIA de
    -- `aguardando`/`automatico`, não a decisão. Quem decide é a função.
    (not p_prefiltro
      or (c.assigned_to_user_id is null and not (c.status = any(p_encerrados)))) as pref_ok,
    (p_atendente is null or c.assigned_to_user_id = p_atendente) as do_atendente,
    -- O filtro de fila da TELA não entra no mapa por fila: cada setor é contado
    -- com o seu próprio id, e manter o da URL pediria `sector_id = A AND = B`.
    (p_setor is null or c.sector_id = p_setor) as do_setor,
    case
      when (not p_prefiltro
            or (c.assigned_to_user_id is null and not (c.status = any(p_encerrados))))
        then public.comando_da_conversa(c)
    end as comando,
    (p_usuario is not null and c.assigned_to_user_id = p_usuario)
      or c.id = any(p_participadas) as minha
  from public.conversations c
  where c.organization_id = p_org
    and (p_canal is null or c.channel_session_id = p_canal)
    and (not p_so_nao_lidas or c.unread_count_for_assignee > 0)
    and (coalesce(array_length(p_desativados, 1), 0) = 0
         or not (c.channel_session_id = any(p_desativados)))
    -- O pessoal do PRÓPRIO usuário entra para ser contado na aba "Pessoal" e sai
    -- de todas as outras por `pessoal_excluida`; o pessoal de outra pessoa não
    -- entra de jeito nenhum. É a mesma exclusão da rota, com o mesmo `not in`.
    and (coalesce(array_length(p_pessoais, 1), 0) = 0
         or not coalesce(c.contact_id = any(p_pessoais), false)
         or coalesce(c.contact_id = any(p_pessoais_visiveis), false))
), agregado as (
  select
    grouping(b.sector_id) = 1 as total,
    b.sector_id,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente and b.pref_ok
                       and b.comando = any(p_comandos)) as n_fila,
    -- O mapa por fila não herda o setor da URL (o `semOFiltroDaTela` de antes).
    count(*) filter (where not b.pessoal_excluida and b.do_atendente and b.pref_ok
                       and b.comando = any(p_comandos)) as n_fila_mapa,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente and b.pref_ok
                       and b.comando = 'automatico') as n_automatico,
    -- "Minhas" IGNORA o atendente escolhido pelo gerente: a lista da aba pede
    -- `assigned_to=me`, que vence a escolha (mesma regra de antes).
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.minha
                       and not (b.status = any(p_terminais))) as n_mine,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente
                       and b.status <> 'archived') as n_all,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente
                       and b.status = 'closed') as n_closed,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente
                       and b.status = 'archived') as n_archived,
    count(*) filter (where b.pessoal_proprio and b.do_setor and b.do_atendente) as n_pessoal
  from base b
  group by grouping sets ((), (b.sector_id))
), totais as (
  select
    coalesce(max(n_fila) filter (where total), 0) as n_fila,
    coalesce(max(n_automatico) filter (where total), 0) as n_automatico,
    coalesce(max(n_mine) filter (where total), 0) as n_mine,
    coalesce(max(n_all) filter (where total), 0) as n_all,
    coalesce(max(n_closed) filter (where total), 0) as n_closed,
    coalesce(max(n_archived) filter (where total), 0) as n_archived,
    coalesce(max(n_pessoal) filter (where total), 0) as n_pessoal,
    -- O grupo com `sector_id is null` é o das conversas sem fila: não é uma fila.
    coalesce(jsonb_object_agg(sector_id, n_fila_mapa)
               filter (where not total and sector_id is not null), '{}'::jsonb) as mapa
  from agregado
)
select jsonb_build_object(
  'fila', t.n_fila,
  'automatico', t.n_automatico,
  'mine', t.n_mine,
  'all', t.n_all,
  'closed', least(t.n_closed, greatest(p_teto - 1, 0)),
  'closed_truncada', t.n_closed >= p_teto,
  'archived', least(t.n_archived, greatest(p_teto - 1, 0)),
  'archived_truncada', t.n_archived >= p_teto,
  'pessoal', t.n_pessoal,
  -- Toda fila da organização aparece, inclusive com zero: o seletor mostra o
  -- número ao lado do nome, e chave ausente viraria `undefined` na tela.
  'por_fila', coalesce(pf.por_fila, '{}'::jsonb)
)
from totais t
cross join lateral (
  select jsonb_object_agg(s, coalesce((t.mapa ->> s::text)::int, 0)) as por_fila
  from unnest(p_setores) as s
) pf;
$$;

comment on function public.fn_inbox_contagens(
  uuid, uuid, uuid, uuid, boolean, uuid, uuid[], text[], boolean, text[], text[],
  uuid[], uuid[], uuid[], uuid[], integer
) is
  'As contagens das abas do Inbox numa varredura só (#4325): fila, automático, minhas, todas, fechadas e arquivadas — mais o pessoal e o mapa por fila. SECURITY INVOKER de propósito: a RLS de conversations continua valendo, e um agent em modo own* recebe o próprio escopo. As réguas (pessoal, canais desativados, pré-filtro do comando e marcador) continuam no TypeScript; a função recebe o resultado delas por parâmetro. Não é usada quando há etiqueta escolhida — ali a rota segue no caminho antigo, para não duplicar a régua do marcador em SQL.';

revoke execute on function public.fn_inbox_contagens(
  uuid, uuid, uuid, uuid, boolean, uuid, uuid[], text[], boolean, text[], text[],
  uuid[], uuid[], uuid[], uuid[], integer
) from public, anon;
grant execute on function public.fn_inbox_contagens(
  uuid, uuid, uuid, uuid, boolean, uuid, uuid[], text[], boolean, text[], text[],
  uuid[], uuid[], uuid[], uuid[], integer
) to authenticated, service_role;
