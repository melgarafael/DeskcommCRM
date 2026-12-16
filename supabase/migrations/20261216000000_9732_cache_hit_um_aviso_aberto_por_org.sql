-- manifest: o aviso "Cache hit de prompt abaixo do alvo" (kind 'other', ref_kind 'cache_hit_ratio', uma linha por organização) não abre em dobro quando dois jobs da mesma organização terminam ao mesmo tempo (issue #6367, continuação da #880). Índice único parcial em (organization_id) where status = 'open' and ref_kind = 'cache_hit_ratio'; cópias abertas repetidas são resolvidas antes (fica a mais antiga).
-- 9732: o aviso de cache hit é um aviso por organização (grão próprio, sem ref_id).
-- O `evaluateCacheHitAlert` (lib/agent-engine/obs/metrics.ts) deduplica com
-- `insert ... where not exists`, e o worker roda jobs em paralelo: dois comandos
-- que começam antes de o primeiro gravar não se veem em READ COMMITTED e os dois
-- inserem. Este índice é a garantia no banco; o escritor trata 23505 como
-- "já havia aviso". Cópias abertas repetidas são RESOLVIDAS, nunca apagadas
-- (régua da 0064). Idempotente: `if not exists` e `row_number()` que casa zero
-- linhas na segunda passada.
with repetidas as (
  select id,
         row_number() over (
           partition by organization_id
           order by created_at asc, id asc
         ) as ordem
    from public.agent_inbox_items
   where status = 'open'
     and ref_kind = 'cache_hit_ratio'
)
update public.agent_inbox_items i
   set status = 'resolved',
       resolved_at = now()
  from repetidas r
 where i.id = r.id
   and r.ordem > 1;

create unique index if not exists agent_inbox_cache_hit_um_aberto_por_org_unico
  on public.agent_inbox_items (organization_id)
  where status = 'open' and ref_kind = 'cache_hit_ratio';
