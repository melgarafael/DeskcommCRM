-- manifest: coluna opcional `channel_sessions.label_color` (cor escolhida do rótulo do número, #5469)
--
-- O rótulo do canal usava uma cor DERIVADA do id (#5500): estável, mas não
-- escolhida por ninguém. Com mais de um número na empresa, a issue pede que o
-- rótulo use a cor que o operador escolheu para aquele número, na tela de
-- Conexões — e que, sem escolha, tudo continue como hoje.
--
-- Nula por padrão: `null` é exatamente "sem escolha", e a tela cai na cor
-- derivada do id. Nenhuma linha existente muda de comportamento no deploy.
--
-- O CHECK só barra formato (hex de seis dígitos minúsculos). A paleta é
-- conferida na rota PATCH /api/v1/channel-sessions/[id]/name, que é o único
-- caminho de escrita: hex livre no banco recriaria, por instalação, o problema
-- de contraste que a paleta das etiquetas veio consertar.
alter table public.channel_sessions
  add column if not exists label_color text;

do $x$
begin
alter table public.channel_sessions
  drop constraint if exists channel_sessions_label_color_check;

alter table public.channel_sessions
  add constraint channel_sessions_label_color_check
  check (label_color is null or label_color ~ '^#[0-9a-f]{6}$');
end $x$;

comment on column public.channel_sessions.label_color is
  'Cor escolhida do rótulo deste número (#rrggbb da paleta das etiquetas). NULL = sem escolha: a tela usa a cor derivada do id.';
