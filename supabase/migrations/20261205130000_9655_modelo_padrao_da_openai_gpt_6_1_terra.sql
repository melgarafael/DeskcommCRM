-- O PADRÃO DA OPENAI PASSA A SER O GPT-6.1-TERRA (#4661).
-- manifest: **O padrão do provedor `openai` no catálogo (`ai_models.is_default_for_provider`) sai do `gpt-5.6-terra` para o `gpt-6.1-terra` (#4661).** Instalação NOVA na OpenAI passa a nascer no modelo de US$ 1/5 por milhão em vez de US$ 2/12 — metade da entrada e ~40% da saída —, e quem já escolheu modelo não muda: a migration mexe só no curado do provedor, nunca em `organizations.settings.llm.default_model`. A limpeza do padrão antigo é CONDICIONAL ao `gpt-6.1-terra` existir e estar vigente (sem ela, uma instalação cujo catálogo ainda não tenha a linha ficaria com a OpenAI SEM padrão e a tela abriria sem modelo), e o fallback automático de `escolherModeloDoProvedor` (mais barato com ferramentas, quando não há curado) continua de pé. Idempotente. Espelho em `supabase/baseline.sql`. Gate: `tests/unit/modelo-padrao-da-openai-tem-fallback.test.ts`.
--
-- ─── POR QUÊ ────────────────────────────────────────────────────────────────
--
-- A 9031 trouxe o `gpt-6.1-terra` para o catálogo e deixou o padrão da OpenAI
-- de propósito no `gpt-5.6-terra`: trocar o modelo de toda instalação nova é
-- decisão de produto, não efeito colateral de catalogar. É esta a migration que
-- toma a decisão (#4661).
--
-- O que muda para quem opera: NADA no modelo que a organização já tem gravado.
-- O turno resolve `settings.llm.default_model` primeiro; essa coluna só nasce
-- com o curado no cadastro de uma organização nova (trigger da 0096) ou quando
-- alguém escolhe na tela. Aqui só o CURADO do provedor muda — quem escolheu fica
-- como está, que é o que a issue pede.
--
-- O que muda no caminho sem par gravado (`escolherModeloDoProvedor`, usado pelo
-- onboarding e pelo `gateway-binding` quando o par não se sustenta): a escolha
-- curada da OpenAI passa a ser o 6.1. O preço por milhão de tokens no catálogo
-- já está nos dois lados desde a 9031 (100/500), então o orçamento acompanha
-- sem nenhuma linha nova em `ai_pricing`.
--
-- ─── A GUARDA, E POR QUE ELA EXISTE ─────────────────────────────────────────
--
-- O índice `ai_models_one_default_per_provider` é UNIQUE parcial e IMEDIATO:
-- limpar o padrão antigo tem de vir ANTES de marcar o novo. Mas limpar sem
-- condição é o defeito oposto — se o `gpt-6.1-terra` não estiver no catálogo
-- (instalação antiga que pulou a 9031, ou linha depreciada), a OpenAI ficaria
-- com ZERO padrão: a tela de Provedores abriria sem modelo pré-selecionado e o
-- onboarding cairia no fallback automático sem ninguém entender por quê.
--
-- Por isso a limpeza pergunta antes se o novo padrão existe E está vigente. Não
-- existindo, nada é tocado: o padrão antigo continua no lugar — o fallback é o
-- estado anterior, nunca o vazio.
--
-- Idempotente: reaplicada, a limpeza não casa (o padrão já é o 6.1) e a marcação
-- não casa (já está `true`).
--
-- ⚠️ O id `gpt-6.1-terra` foi conferido na documentação oficial e no AI Gateway
-- da Vercel em 27/10/2026 (cabeçalho da 9031), NÃO em `GET /v1/models` — não há
-- chave OpenAI nesta máquina. A troca do padrão não depende dessa conferência
-- para ser reversível: é uma linha de catálogo, e a 9031 registra a mesma
-- ressalva.

-- ---------------------------------------------------------------------------
-- 1. desmarca o padrão anterior — SÓ se o novo existir e estiver vigente
-- ---------------------------------------------------------------------------
update public.ai_models set is_default_for_provider = false
 where provider = 'openai'
   and is_default_for_provider
   and model_id <> 'gpt-6.1-terra'
   and exists (
     select 1 from public.ai_models novo
      where novo.provider = 'openai'
        and novo.model_id = 'gpt-6.1-terra'
        and novo.deprecated_at is null
   );

-- ---------------------------------------------------------------------------
-- 2. marca o novo padrão (no-op quando ele já é o padrão)
-- ---------------------------------------------------------------------------
update public.ai_models set is_default_for_provider = true
 where provider = 'openai'
   and model_id = 'gpt-6.1-terra'
   and deprecated_at is null;
