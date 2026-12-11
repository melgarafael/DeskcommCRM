-- manifest: identidade do clique da Meta (IP e navegador) com prazo de 90 dias e fora na anonimização e na exclusão do contato — colunas `client_ip_address` e `client_user_agent` em `public.meta_ads_click_refs`, `fn_expurgar_identidade_do_clique_vencida` (que também redige, sem olhar a idade, o clique de contato já anonimizado) e o gatilho `fn_lgpd_limpar_identidade_do_clique` (#5391, fatia 4b). Gate: `tests/invariants/identidade-do-clique-expurgo-e-anonimizacao.test.ts`
--
-- ─── O que muda ──────────────────────────────────────────────────────────────
-- O clique da Meta (`meta_ads_click_refs`) passa a guardar, ao lado do `query_raw`,
-- o IP e o navegador de quem clicou. A Meta pede os dois no evento de conversão
-- (`client_ip_address` e `client_user_agent`) e só o clique os conhece: a mensagem
-- do WhatsApp chega pelo servidor da Meta, sem nenhum dos dois. Quem escreve é a
-- rota do clique; quem lê é o envio, pelo clique CASADO mais recente do contato.
--
-- ─── Por que a identidade tem prazo e sai com o contato ──────────────────────
-- IP, navegador e os cookies `fbc` e `fbp` (que o `query_raw` já guardava) são
-- dado pessoal ligado ao `contact_id`. Sem prazo e sem a saída da LGPD, o clique
-- seria o único lugar do banco em que anonimizar ou excluir o contato devolve
-- SUCESSO e o que o identifica continua legível. São três saídas, e as três
-- REDIGEM a linha em vez de apagá-la: ficam o token, as UTM, o `fbclid` e o
-- vínculo com o contato, que são rótulo de campanha e identificador do anúncio,
-- e é deles que a atribuição histórica precisa.
--
--   1. PRAZO. `fn_expurgar_identidade_do_clique_vencida` redige o clique com mais
--      de 90 dias, em lotes. O piso de 90 dias mora no corpo da função, para
--      valer contra qualquer chamador; quem a chama é o cron `data-retention`.
--      A mesma rodada redige, SEM olhar a idade, o clique cujo contato já está
--      anonimizado: o gatilho da anonimização (2) só vê o que já está ligado à
--      ficha no instante da virada, e o casamento tardio do clique com a ficha
--      (`casarClickRef`) pode acontecer depois dela. A janela dessa corrida é a
--      da próxima rodada do cron: trancar as duas tabelas para fechá-la de vez
--      arriscaria impasse (deadlock) nos dois sentidos, e o backfill ([5/5]) cura
--      o mesmo a cada atualização.
--   2. ANONIMIZAÇÃO. `fn_lgpd_limpar_identidade_do_clique` roda na virada de
--      `contacts.is_anonymized`, o desenho da 0391: a porta por onde passam os
--      dois caminhos que anonimizam um contato (o pedido formal e o botão da
--      ficha). Limpa a identidade de TODOS os cliques do contato, os casados e
--      os que a inferência por horário apenas reservou.
--      `fn_lgpd_cascade_redact_contact` NÃO é redefinida.
--   3. EXCLUSÃO. A FK `contact_id` é `on delete set null`: apagada a ficha, o
--      clique ficaria sem contato e com a identidade legível, fora do alcance de
--      qualquer anonimização. A mesma função roda ANTES do delete, quando o
--      vínculo ainda existe. O gatilho fica em `contacts` e não na coluna de
--      propósito: a inferência por horário solta a reserva (`contact_id = null`,
--      `lib/leads/origem-por-horario.ts`) e o clique volta a ser órfão legítimo.
--      Isso não pode apagar a identidade dele.
--
-- ─── A forma do `query_raw` ──────────────────────────────────────────────────
-- A coluna é jsonb sem CHECK de forma. Um valor escalar como `"fbc"` faria o
-- operador `-` abortar o lote inteiro (`cannot delete from scalar`), e o `?|` o
-- escolheria para sempre. Por isso o ramo dos cookies do predicado é
-- `(jsonb_typeof(query_raw) = 'object' and query_raw ?| array['fbc','fbp'])`, igual
-- no índice, no WHERE e no UPDATE do expurgo, nos gatilhos e no backfill, e o SET é guardado
-- por `case`. As duas guardas juntas: só a do SET deixaria a linha dentro do
-- predicado (o dreno nunca converge), e uma guarda externa em todo o predicado
-- deixaria sem redação a linha que tem IP e `query_raw` escalar.
--
-- ─── Os índices ──────────────────────────────────────────────────────────────
-- `meta_ads_click_refs_identidade_idx` serve ao expurgo: só guarda o clique que
-- ainda carrega identidade, esvazia sozinho à medida que o expurgo e os gatilhos
-- trabalham, e o WHERE do expurgo repete o predicado dele ao pé da letra.
-- `meta_ads_click_refs_contact_idx` serve à ação da FK, aos dois gatilhos e ao
-- backfill: a coluna tinha FK e nenhum índice, e sem ele cada contato anonimizado
-- ou excluído varreria a tabela inteira.
-- O ramo do contato anonimizado é um filtro POR CIMA do índice (subconsulta não entra
-- em predicado de índice parcial): o índice segue sendo o caminho de acesso e só guarda
-- quem ainda carrega identidade. O planejador resolve o `exists` como uma tabela de hash
-- dos contatos anonimizados, lida uma vez por chamada. Medido contra a alternativa de
-- dois conjuntos unidos (`union`), com 300 mil cliques com identidade: no lote cheio o
-- `exists` leva cerca de 27 ms e o `union` cerca de 122 ms; na chamada final, a que vem
-- incompleta, o `exists` percorre o índice parcial inteiro (cerca de 300 ms) e o `union`
-- não (cerca de 75 ms). Nenhuma das duas formas ganha nos dois casos, e fica a mais simples.
--
-- ─── Rodadas concorrentes ────────────────────────────────────────────────────
-- O UPDATE do expurgo repete o predicado de identidade. Duas rodadas que escolhem o
-- mesmo lote não contam a mesma linha duas vezes: a segunda espera o lock da primeira
-- e, ao acordar, reavalia a linha. Já limpa, ela sai do UPDATE e da contagem que o
-- cron registra.
-- Repete também o MOTIVO (prazo OU contato anonimizado). O lote é escolhido antes do
-- lock, e a linha pode mudar de dono na espera: a reserva de um contato anonimizado
-- promovida a um contato ativo (`casarClickRef`) sai do UPDATE, em vez de perder a
-- identidade de um clique recente.
--
-- As duas funções são `security definer` e ficam fechadas para `public`, `anon` e
-- `authenticated`: a tabela é só do servidor (RLS ligada, sem policy, sem grant
-- para quem não é `service_role`). A da limpeza precisa ser `definer` por causa
-- da exclusão: `fn_apagar_contato_com_historico` é `security invoker` e roda como
-- `authenticated`, que não tem privilégio nenhum nesta tabela.
--
-- Migration idempotente: o `update.sh` re-aplica o mesmo bloco, que também vai
-- como apêndice do `baseline.sql`.

-- [1/5] as colunas
alter table public.meta_ads_click_refs
  add column if not exists client_ip_address inet,
  add column if not exists client_user_agent text
    constraint meta_ads_click_refs_client_user_agent_check
    check (client_user_agent is null or char_length(client_user_agent) between 1 and 512);

comment on column public.meta_ads_click_refs.client_ip_address is
  'IP de quem clicou, como chegou à rota do clique (IPv4 ou IPv6, sem zona nem máscara). Dado pessoal: vira nulo aos 90 dias (fn_expurgar_identidade_do_clique_vencida), quando o contato é anonimizado e quando é excluído (fn_lgpd_limpar_identidade_do_clique).';
comment on column public.meta_ads_click_refs.client_user_agent is
  'Cabeçalho user-agent da requisição do clique: ASCII imprimível, de 1 a 512 caracteres, ou nulo (descartado, nunca cortado). Dado pessoal: mesmo ciclo de vida do IP.';

-- [2/5] os índices
create index if not exists meta_ads_click_refs_identidade_idx
  on public.meta_ads_click_refs (created_at)
  where client_ip_address is not null
     or client_user_agent is not null
     or (jsonb_typeof(query_raw) = 'object' and query_raw ?| array['fbc','fbp']);

create index if not exists meta_ads_click_refs_contact_idx
  on public.meta_ads_click_refs (contact_id)
  where contact_id is not null;

-- [3/5] o prazo e o contato anonimizado: o expurgo
-- Redige o clique que passou do prazo OU que pertence a contato já anonimizado, de qualquer
-- idade. O UPDATE repete as duas condições, porque a linha pode mudar enquanto ele espera o
-- lock: a de identidade (rodadas concorrentes não contam a mesma linha duas vezes) e a do
-- motivo (a reserva promovida a um contato ativo não perde um clique recente).
create or replace function public.fn_expurgar_identidade_do_clique_vencida(
  p_retencao_dias int default null,
  p_limite int default null
) returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_dias int := greatest(coalesce(p_retencao_dias, 90), 90);
  v_limite int := least(greatest(coalesce(p_limite, 1000), 1), 10000);
  v_redigidas int;
begin
  with vencidos as (
    select id
      from public.meta_ads_click_refs r
     where (client_ip_address is not null
            or client_user_agent is not null
            or (jsonb_typeof(query_raw) = 'object' and query_raw ?| array['fbc','fbp']))
       and (created_at < now() - make_interval(days => v_dias)
            or exists (select 1
                         from public.contacts c
                        where c.id = r.contact_id
                          and c.organization_id = r.organization_id
                          and c.is_anonymized is true))
     order by created_at
     limit v_limite
  )
  update public.meta_ads_click_refs r
     set client_ip_address = null,
         client_user_agent = null,
         query_raw = case when jsonb_typeof(query_raw) = 'object' then query_raw - 'fbc' - 'fbp' else query_raw end
    from vencidos v
   where r.id = v.id
     and (r.client_ip_address is not null
          or r.client_user_agent is not null
          or (jsonb_typeof(r.query_raw) = 'object' and r.query_raw ?| array['fbc','fbp']))
     and (r.created_at < now() - make_interval(days => v_dias)
          or exists (select 1
                       from public.contacts c
                      where c.id = r.contact_id
                        and c.organization_id = r.organization_id
                        and c.is_anonymized is true));
  get diagnostics v_redigidas = row_count;
  return v_redigidas;
end;
$$;
revoke all    on function public.fn_expurgar_identidade_do_clique_vencida(int,int) from public;
revoke execute on function public.fn_expurgar_identidade_do_clique_vencida(int,int) from anon;
revoke execute on function public.fn_expurgar_identidade_do_clique_vencida(int,int) from authenticated;
grant  execute on function public.fn_expurgar_identidade_do_clique_vencida(int,int) to service_role;

-- [4/5] a anonimização e a exclusão do contato: a limpeza
create or replace function public.fn_lgpd_limpar_identidade_do_clique()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_contato uuid;
begin
  if tg_op = 'DELETE' then
    v_org := old.organization_id;
    v_contato := old.id;
  else
    v_org := new.organization_id;
    v_contato := new.id;
  end if;

  update public.meta_ads_click_refs
     set client_ip_address = null,
         client_user_agent = null,
         query_raw = case when jsonb_typeof(query_raw) = 'object' then query_raw - 'fbc' - 'fbp' else query_raw end
   where organization_id = v_org
     and contact_id = v_contato
     and (client_ip_address is not null
          or client_user_agent is not null
          or (jsonb_typeof(query_raw) = 'object' and query_raw ?| array['fbc','fbp']));

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
revoke all    on function public.fn_lgpd_limpar_identidade_do_clique() from public;
revoke execute on function public.fn_lgpd_limpar_identidade_do_clique() from anon;
revoke execute on function public.fn_lgpd_limpar_identidade_do_clique() from authenticated;

drop trigger if exists trg_contacts_anonimizado_limpa_identidade_do_clique on public.contacts;
create trigger trg_contacts_anonimizado_limpa_identidade_do_clique
  after update of is_anonymized on public.contacts
  for each row
  when (new.is_anonymized is true and old.is_anonymized is distinct from true)
  execute function public.fn_lgpd_limpar_identidade_do_clique();

drop trigger if exists trg_contacts_excluido_limpa_identidade_do_clique on public.contacts;
create trigger trg_contacts_excluido_limpa_identidade_do_clique
  before delete on public.contacts
  for each row
  execute function public.fn_lgpd_limpar_identidade_do_clique();

-- [5/5] o resíduo: cliques que já pertencem a contato anonimizado
-- Auto-curativo e idempotente: limpa a identidade dos cliques cujo contato já
-- está anonimizado e que o gatilho não alcançou (anonimizado antes desta
-- migration, ou clique gravado para a ficha depois da virada). Com o índice
-- parcial, a varredura só lê quem ainda tem identidade.
update public.meta_ads_click_refs r
   set client_ip_address = null,
       client_user_agent = null,
       query_raw = case when jsonb_typeof(r.query_raw) = 'object' then r.query_raw - 'fbc' - 'fbp' else r.query_raw end
  from public.contacts c
 where c.id = r.contact_id
   and c.organization_id = r.organization_id
   and c.is_anonymized is true
   and (r.client_ip_address is not null
        or r.client_user_agent is not null
        or (jsonb_typeof(r.query_raw) = 'object' and r.query_raw ?| array['fbc','fbp']));
