-- manifest: bucket privado `profile-avatars` — a foto de perfil que a pessoa envia pelo Perfil (#6002), servida por rota same-origin e com sessão, porque o link colado no campo «Avatar URL» (Drive, Instagram) costuma ser de uma página, não de uma imagem.
--
-- 9697 — a foto do perfil deixa de depender de um link externo (#6002).
--
-- O relato (operador de uma instalação em produção, GreatMulti/PT) é objetivo: o
-- Perfil só aceita colar uma URL, e o link que a pessoa tem à mão (Google
-- Drive, Instagram) costuma ser de uma página, não de uma imagem: nada
-- renderiza, e a pessoa fica nas iniciais sem ter onde hospedar a foto. Não é o
-- CSP: o `img-src 'self' data: blob:` de `next.config.ts` viaja só no
-- `Content-Security-Policy-Report-Only`, que registra e não bloqueia.
--
-- ─── Por que um bucket PRÓPRIO, e não o `whatsapp-media` ─────────────────────
--
-- `whatsapp-media` é a casa da mídia de CONVERSA: ele encolhe pela retenção da
-- organização (`fn_enfileirar_midia_vencida`, migration 0432) e a varredura
-- alcança `<org>/avatars/…`. Uma foto de perfil não é mídia de conversa — ela
-- não deve expirar com o histórico e não pertence a uma organização (a mesma
-- pessoa pode estar em mais de uma). Reusar aquele bucket misturaria dois ciclos
-- de vida, e o primeiro expurgo apagaria o rosto de quem está na tela.
--
-- ─── PRIVADO, sem policy em `storage.objects` ───────────────────────────────
--
-- Diferente de `brand-logos` (0158), que é público porque o logo aparece no
-- `/login`, sem sessão, o avatar só é mostrado a quem está logado. `public =
-- false` e NENHUMA policy: quem escreve é o `service_role`, dentro da rota
-- `/api/v1/profile/avatar`, depois do gate de sessão; quem lê é a rota
-- `/api/v1/profile/avatar/{id}`, também com sessão. O arquivo nunca é alcançável
-- por URL do Storage.
--
-- `allowed_mime_types` é a segunda opinião sobre o tipo: a rota decide pelos
-- BYTES (`lib/profile/avatar-arquivo.ts`), e esta lista — que o Storage compara
-- com o `content-type` que a própria rota envia — só recusaria um upload feito
-- por fora dela. PNG, JPEG e WebP, os três que a tela oferece.
--
-- 2097152 = 2 MB = `TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL` (`lib/profile/avatar.ts`).
-- Dois tetos diferentes fariam a rota aceitar o que o Storage recusa, e a pessoa
-- leria "erro ao subir a foto" no lugar do motivo.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'profile-avatars',
  'profile-avatars',
  false,
  2097152,
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
