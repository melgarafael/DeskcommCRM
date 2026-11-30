-- manifest: os buckets de anexo aceitam 100 MiB por arquivo (#5305) — o teto do app e o do Storage passam a ser o mesmo número
--
-- Por que existe: os buckets nasceram com `file_size_limit = 52428800` (50 MiB)
-- e a aplicação com `MAX_MEDIA_BYTES` copiando esse número. Subir só a constante
-- de `lib/messaging/media/types.ts` deixaria o upload do front passar e o
-- Storage recusar no fim — a classe de defeito que a #5305 pede para não repetir
-- ("sem rejeições inesperadas entre camadas"). O teto agora vem daqui nos dois
-- lados, e `tests/unit/anexo-de-100-mb.test.ts` lê este arquivo e o baseline
-- para reprovar quem mudar um sem o outro.
--
-- `crm_materiais.tamanho` tem CHECK próprio com o número antigo (migration 9222);
-- sem ele, o material de 100 MB quebraria no INSERT depois de já estar no bucket.
--
-- Idempotente: `update` por id e o CHECK é derrubado antes de ser recriado.
update storage.buckets
   set file_size_limit = 104857600
 where id in ('whatsapp-media', 'internal-media', 'propostas', 'crm-materiais');

alter table public.crm_materiais
  drop constraint if exists crm_materiais_tamanho_check;

alter table public.crm_materiais
  add constraint crm_materiais_tamanho_check
  check (tamanho > 0 and tamanho <= 104857600);
