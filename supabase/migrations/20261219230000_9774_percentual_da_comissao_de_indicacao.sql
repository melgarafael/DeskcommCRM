-- manifest: **A comissão de indicação vira configuração da instalação (#6442, saída 1).** `platform_settings` ganha a coluna opcional `percentual_de_indicacao` (smallint 0..100, nula por padrão): nula = o padrão do produto, 20% (2000 bps), como hoje; o percentual gravado na aba Indicações de `/admin/cobranca` vira bps (percentual × 100) e chega às duas leituras do programa de indicação (`relatorioDoIndicador` e `relatorioDasIndicacoes`). Sem default e sem backfill: instalação existente segue em 20% sem ninguém fazer nada; a leitura degrada para o padrão se o valor estiver ausente ou inválido.
--
-- 9774 — o percentual da comissão de indicação da INSTALAÇÃO.
--
-- A tabela `platform_settings` é singleton (id = 1) e já guarda as decisões de
-- instalação: política de cadastro (0253), comportamento (0331) e molde de IA
-- (9096). O percentual entra como coluna nullable, no mesmo molde, e não como
-- tabela nova: é uma chave só, do servidor inteiro, sem histórico próprio (a
-- troca fica na trilha de auditoria, ação `platform.indicacao_comissao_updated`).
--
-- `null` significa "nunca configurado" e vale `PERCENTUAL_PADRAO_BPS` (2000 =
-- 20%), o comportamento anterior à issue. O CHECK recusa valor fora de 0..100
-- (a tela trabalha em % inteiro), e a leitura em TypeScript ainda valida o que
-- veio do banco — um valor inválido gravado à mão volta a 20%, nunca vira
-- comissão absurda.
--
-- Leitura/escrita só do servidor (service_role, como as demais colunas desta
-- tabela; RLS ligada sem policy desde a 0253). Sem função, sem policy e sem
-- dado existente tocado: `add column if not exists` e a CHECK em par
-- drop/add para reaplicar.

alter table public.platform_settings
  add column if not exists percentual_de_indicacao smallint;

alter table public.platform_settings
  drop constraint if exists platform_settings_percentual_de_indicacao_faixa;
alter table public.platform_settings
  add constraint platform_settings_percentual_de_indicacao_faixa
  check (
    percentual_de_indicacao is null
    or percentual_de_indicacao between 0 and 100
  );

comment on column public.platform_settings.percentual_de_indicacao is
  'Comissão de indicação da INSTALAÇÃO em % inteiro (0..100), sobre o preço do plano pago: o valor vira bps (percentual × 100) nas duas leituras do programa de indicação (lib/cobranca/percentual-de-comissao.ts). null = nunca configurado; vale o padrão do produto, 20% (2000 bps). Escrita só pela aba Indicações de /admin/cobranca (app/actions/settings/updatePercentualDeIndicacao.ts, gate is_platform_admin).';

notify pgrst, 'reload schema';
