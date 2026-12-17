-- manifest: **O aviso "as respostas da IA estão esperando a janela de envio abrir" não abre em dobro com dois turnos ao mesmo tempo no mesmo canal.** `avisarJanelaFechada` deduplicava com `insert ... where not exists` sem índice; o worker roda turnos em paralelo e a janela fecha para o número inteiro, então dois turnos do mesmo canal chegam juntos e os dois inserem (medido: 2 avisos com transações sobrepostas, 1 em série). Índice único parcial `agent_inbox_janela_fechada_aberto_unico` em `(organization_id, ref_id)` `where status = 'open' and ref_kind = 'janela_de_envio_fechada'`; o escritor trata `23505` como "já havia aviso" (sem `on conflict`, para não falhar em instalação que ainda não tem o índice). Cópias abertas repetidas são RESOLVIDAS antes do índice (fica a mais antiga). Aditiva e idempotente; bloco no baseline logo antes da VARREDURA anon. Gate: `tests/invariants/aviso-de-janela-um-por-canal.test.ts`.
--
-- 9729: o aviso de janela fechada é um por canal, também com dois turnos ao mesmo tempo.
--
-- O aviso "as respostas da IA estão esperando a janela de envio abrir" é um por
-- CANAL enquanto estiver aberto (`lib/agent-engine/pacing/aviso-de-janela.ts`),
-- mas a deduplicação era `insert ... where not exists` sem índice que a
-- sustentasse. O worker roda turnos em paralelo, e a janela fecha para o número
-- inteiro: dois turnos de contatos diferentes do mesmo canal chegam juntos ao
-- portão, e no READ COMMITTED os dois inserem. Medido no Postgres: duas
-- transações sobrepostas abrem 2 avisos; em série, 1.
-- Índice único parcial em (organization_id, ref_id) só para este `ref_kind` e só
-- enquanto `open` (a linha resolvida sai do índice e a próxima janela fechada
-- abre aviso novo). O escritor trata o `23505` do índice como "já havia aviso
-- aberto" (sem `on conflict`, que falharia em instalação ainda sem o índice).
-- Cópias abertas repetidas são RESOLVIDAS antes do índice (fica a mais antiga;
-- nenhuma é apagada, régua da 0064/0539), senão o `create unique index`
-- pararia a atualização de quem já passou pela corrida.
with repetidas as (
  select id,
         row_number() over (
           partition by organization_id, ref_id
           order by created_at asc, id asc
         ) as ordem
    from public.agent_inbox_items
   where status = 'open'
     and ref_kind = 'janela_de_envio_fechada'
)
update public.agent_inbox_items i
   set status = 'resolved',
       resolved_at = now()
  from repetidas r
 where i.id = r.id
   and r.ordem > 1;

create unique index if not exists agent_inbox_janela_fechada_aberto_unico
  on public.agent_inbox_items (organization_id, ref_id)
  where status = 'open' and ref_kind = 'janela_de_envio_fechada';
