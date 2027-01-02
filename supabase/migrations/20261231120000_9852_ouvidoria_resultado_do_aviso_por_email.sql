-- manifest: **A Ouvidoria guarda o resultado do aviso por e-mail (#3611).** `fn_ouvidoria_provisionar()` passa a criar `aviso_status` (`pendente`, `enviando`, `enviado`, `falhou`, `sem_servidor`; nulo quando não havia endereço configurado) e `aviso_em` em `ouvidoria_manifestacoes`, com `add column if not exists`. Quem já instalou o módulo recebe as colunas pela chamada do fim do arquivo; quem não instalou continua sem a tabela. Leitura e escrita seguem as da 9040: só o administrador da própria organização lê, só o servidor grava. No `baseline.sql` a função é definida uma vez, no lugar dela, e a reaplicação é a de `fn_reaplicar_modulos_instalados()`.

create or replace function public.fn_ouvidoria_provisionar()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  create table if not exists public.ouvidoria_manifestacoes (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    protocolo text not null
      check (protocolo ~ '^OUV-[0-9]{8}-[0-9A-F]{8}$'),
    canal text not null
      check (canal in ('whatsapp', 'web', 'email', 'telefone', 'presencial', 'outro')),
    texto text not null
      check (char_length(btrim(texto)) between 1 and 20000),
    contact_id uuid references public.contacts(id) on delete set null,
    status text not null default 'recebida'
      check (status in ('recebida', 'em_analise', 'concluida')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  alter table public.ouvidoria_manifestacoes
    add column if not exists aviso_status text
      check (aviso_status in ('pendente', 'enviando', 'enviado', 'falhou', 'sem_servidor')),
    add column if not exists aviso_em timestamptz;

  create unique index if not exists ouvidoria_manifestacoes_protocolo_org_idx
    on public.ouvidoria_manifestacoes (organization_id, protocolo);
  create index if not exists ouvidoria_manifestacoes_org_created_idx
    on public.ouvidoria_manifestacoes (organization_id, created_at desc);
  create index if not exists ouvidoria_manifestacoes_contact_idx
    on public.ouvidoria_manifestacoes (contact_id)
    where contact_id is not null;

  alter table public.ouvidoria_manifestacoes enable row level security;

  drop policy if exists ouvidoria_manifestacoes_admin_select on public.ouvidoria_manifestacoes;
  create policy ouvidoria_manifestacoes_admin_select
    on public.ouvidoria_manifestacoes
    for select using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    );

  revoke all on public.ouvidoria_manifestacoes from public, anon, authenticated;
  grant select on public.ouvidoria_manifestacoes to authenticated;
  grant all on public.ouvidoria_manifestacoes to service_role;

  do $c$
  begin
    if to_regclass('public.ouvidoria_manifestacoes') is not null then
      comment on column public.ouvidoria_manifestacoes.protocolo is
        'Protocolo da manifestação, GERADO NO SERVIDOR (lib/ouvidoria/registro.ts) — nunca aceito do cliente. Único POR ORGANIZAÇÃO (índice ouvidoria_manifestacoes_protocolo_org_idx); a forma OUV-AAAAMMDD-XXXXXXXX é cobrada pelo CHECK da coluna (9040).';
      comment on column public.ouvidoria_manifestacoes.contact_id is
        'Contato do CRM que relatou, OPCIONAL. on delete set null: apagar ou anonimizar a pessoa NÃO apaga a manifestação nem o protocolo (decisão escrita no catálogo LGPD dos invariantes).';
      comment on column public.ouvidoria_manifestacoes.status is
        'recebida -> em_analise -> concluida. A transição é da tela de gestão (fatia seguinte); esta fatia só grava o estado inicial.';
      comment on column public.ouvidoria_manifestacoes.aviso_status is
        'Resultado do aviso por e-mail desta manifestação (9852). Nulo = não havia endereço configurado. enviando = reservada pelo worker antes do envio, e nunca reenviada.';
      comment on column public.ouvidoria_manifestacoes.aviso_em is
        'Quando o resultado do aviso por e-mail foi gravado (9852).';
    end if;
  end
  $c$;

  perform public.fn_proteger_modulo_provisionado();
end;
$f$;

revoke execute on function public.fn_ouvidoria_provisionar() from public, anon, authenticated;
grant execute on function public.fn_ouvidoria_provisionar() to service_role;

comment on function public.fn_ouvidoria_provisionar() is
  'Provisiona o schema do módulo de Ouvidoria (ADR-0002 D2): a tabela ouvidoria_manifestacoes, que sai do baseline e nasce na instalação do módulo. Sem parâmetro e com EXECUTE só de service_role (D4); termina em fn_proteger_modulo_provisionado() para a tabela nascer protegida na mesma transação (D5).';

do $reaplicar$ begin
  if exists (select 1 from public.modulos_instalados where modulo = 'ouvidoria') then
    perform public.fn_ouvidoria_provisionar();
  end if;
end $reaplicar$;

notify pgrst, 'reload schema';
