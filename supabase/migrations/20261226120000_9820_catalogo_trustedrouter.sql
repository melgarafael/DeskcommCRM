-- manifest: **Catálogo da TrustedRouter.** Agregador OpenAI-compatível como a AI/ML API (9475), pela mesma fábrica `@ai-sdk/openai` com `.chat()` e pelo vocabulário aberto de `provider` da 0127. 14 modelos de 11 fabricantes, com ids, contexto e preço conferidos em `GET https://api.trustedrouter.com/v1/models` (todos com `tools` em `supported_parameters`), convertidos para centavos por milhão. Insere em `ai_pricing` os mesmos ids com `on conflict do nothing`. Sem `is_default_for_provider`. Idempotente (`on conflict do update`), sem coluna nem função nova.
-- ============================================================================
-- 9820: CATÁLOGO DA TRUSTEDROUTER
--
-- A TrustedRouter é um agregador OpenAI-compatível, como a AI/ML API (9475):
-- uma chave dá acesso a modelos de vários fabricantes, com ids
-- `fabricante/modelo`. Entra pela mesma fábrica `@ai-sdk/openai` (`.chat()`),
-- sem SDK novo, com endpoint fixo em `https://api.trustedrouter.com/v1`.
--
-- ## Procedência dos ids e dos preços
--
--   GET https://api.trustedrouter.com/v1/models (público, sem chave), consultado
--   em 2026-12-26. Todos trazem `tools` em `supported_parameters`;
--   `supports_vision` é `image` em `architecture.input_modalities`. Preço em
--   dólares por token (`pricing.prompt` / `pricing.completion`), convertido para
--   CENTAVOS por milhão e arredondado para o centavo:
--
--     deepseek/deepseek-v4-flash     0,09495 / 0,1899   US$/1M  →     9 /   19
--     anthropic/claude-haiku-5.5      0,1055 / 0,5275   US$/1M  →    11 /   53  (até 100000 tokens de entrada)
--     z-ai/glm-5.3                    0,1899 / 1,477    US$/1M  →    19 /  148
--     moonshotai/kimi-k3.1-pro        0,2532 / 4,1567   US$/1M  →    25 /  416
--     mistralai/mistral-large-4       0,7385 / 2,2155   US$/1M  →    74 /  222
--     google/gemini-3.8-flash        0,79125 / 3,95625  US$/1M  →    79 /  396
--     minimax/minimax-m4               0,844 / 3,2705   US$/1M  →    84 /  327
--     openai/gpt-6.1-terra             1,055 / 5,275    US$/1M  →   106 /  528  (até 272000 tokens de entrada)
--     meta/muse-spark-1.3            1,31875 / 4,48375  US$/1M  →   132 /  448
--     qwen/qwen4-max                1,490715 / 4,4732   US$/1M  →   149 /  447
--     x-ai/grok-4.7                     2,11 / 6,33     US$/1M  →   211 /  633  (até 199999 tokens de entrada)
--     openai/gpt-6.1-sol                2,11 / 10,55    US$/1M  →   211 / 1055  (até 272000 tokens de entrada)
--     anthropic/claude-sonnet-5.5       2,11 / 10,55    US$/1M  →   211 / 1055
--     anthropic/claude-opus-5.6         4,22 / 21,1     US$/1M  →   422 / 2110
--
-- Onde o preço sobe com o tamanho da entrada, vale a primeira faixa (indicada ao
-- lado): a tabela guarda um preço só por modelo.
--
-- Mesmo limite de `ai_pricing` descrito na 0410: o preço resolve só por
-- `model_id`, sem provider. Por isso a linha nasce com `do nothing` e não pisa na
-- que a instalação já tem.
--
-- Sem `is_default_for_provider`: a escolha recai no mais barato com ferramentas
-- (`escolherModeloDoProvedor`), como nos outros agregadores.
--
-- Idempotente: `on conflict do update`. Sem coluna nova, sem função, sem
-- backfill de dado existente.
-- ============================================================================

insert into public.ai_models
  (provider, model_id, display_name, description, context_window,
   input_price_per_million_cents, output_price_per_million_cents,
   supports_tools, supports_vision)
values
  ('trustedrouter', 'deepseek/deepseek-v4-flash', 'DeepSeek V4 Flash (TrustedRouter)',
   'O mais barato da lista, para atendimento de volume.',
   1048576, 9, 19, true, false),
  ('trustedrouter', 'anthropic/claude-haiku-5.5', 'Claude Haiku 5.5 (TrustedRouter)',
   'Rápido, para atendimentos curtos e classificação. Enxerga imagem.',
   1000000, 11, 53, true, true),
  ('trustedrouter', 'z-ai/glm-5.3', 'GLM 5.3 (TrustedRouter)',
   'Custo baixo com contexto longo. Enxerga imagem.',
   1048576, 19, 148, true, true),
  ('trustedrouter', 'moonshotai/kimi-k3.1-pro', 'Kimi K3.1 Pro (TrustedRouter)',
   'Entrada barata, para conversas com muito histórico. Enxerga imagem.',
   1048576, 25, 416, true, true),
  ('trustedrouter', 'mistralai/mistral-large-4', 'Mistral Large 4 (TrustedRouter)',
   'Modelo europeu de uso geral. Enxerga imagem.',
   1048576, 74, 222, true, true),
  ('trustedrouter', 'google/gemini-3.8-flash', 'Gemini 3.8 Flash (TrustedRouter)',
   'Rápido, com contexto muito longo. Enxerga imagem.',
   1048576, 79, 396, true, true),
  ('trustedrouter', 'minimax/minimax-m4', 'MiniMax M4 (TrustedRouter)',
   'Uso geral com contexto longo. Enxerga imagem.',
   1048576, 84, 327, true, true),
  ('trustedrouter', 'openai/gpt-6.1-terra', 'GPT-6.1 Terra (TrustedRouter)',
   'Equilíbrio entre custo e qualidade. Enxerga imagem.',
   1050000, 106, 528, true, true),
  ('trustedrouter', 'meta/muse-spark-1.3', 'Muse Spark 1.3 (TrustedRouter)',
   'Uso geral com contexto longo. Enxerga imagem.',
   1048576, 132, 448, true, true),
  ('trustedrouter', 'qwen/qwen4-max', 'Qwen4 Max (TrustedRouter)',
   'O modelo maior da família Qwen4. Enxerga imagem.',
   1000000, 149, 447, true, true),
  ('trustedrouter', 'x-ai/grok-4.7', 'Grok 4.7 (TrustedRouter)',
   'Uso geral, para respostas mais elaboradas. Enxerga imagem.',
   500000, 211, 633, true, true),
  ('trustedrouter', 'openai/gpt-6.1-sol', 'GPT-6.1 Sol (TrustedRouter)',
   'Para atendimentos que pedem mais raciocínio. Enxerga imagem.',
   1050000, 211, 1055, true, true),
  ('trustedrouter', 'anthropic/claude-sonnet-5.5', 'Claude Sonnet 5.5 (TrustedRouter)',
   'Segue bem instruções longas e usa as ferramentas do CRM. Enxerga imagem.',
   1000000, 211, 1055, true, true),
  ('trustedrouter', 'anthropic/claude-opus-5.6', 'Claude Opus 5.6 (TrustedRouter)',
   'O mais caro da lista, para os casos mais difíceis. Enxerga imagem.',
   1000000, 422, 2110, true, true)
on conflict (provider, model_id) do update set
  display_name = excluded.display_name,
  description = excluded.description,
  context_window = excluded.context_window,
  input_price_per_million_cents = excluded.input_price_per_million_cents,
  output_price_per_million_cents = excluded.output_price_per_million_cents,
  supports_tools = excluded.supports_tools,
  supports_vision = excluded.supports_vision;

insert into public.ai_pricing
  (model, prompt_cents_per_million_tokens, completion_cents_per_million_tokens, notes)
values
  ('deepseek/deepseek-v4-flash', 9, 19, 'catálogo 9820 (TrustedRouter)'),
  ('anthropic/claude-haiku-5.5', 11, 53, 'catálogo 9820 (TrustedRouter)'),
  ('z-ai/glm-5.3', 19, 148, 'catálogo 9820 (TrustedRouter)'),
  ('moonshotai/kimi-k3.1-pro', 25, 416, 'catálogo 9820 (TrustedRouter)'),
  ('mistralai/mistral-large-4', 74, 222, 'catálogo 9820 (TrustedRouter)'),
  ('google/gemini-3.8-flash', 79, 396, 'catálogo 9820 (TrustedRouter)'),
  ('minimax/minimax-m4', 84, 327, 'catálogo 9820 (TrustedRouter)'),
  ('openai/gpt-6.1-terra', 106, 528, 'catálogo 9820 (TrustedRouter)'),
  ('meta/muse-spark-1.3', 132, 448, 'catálogo 9820 (TrustedRouter)'),
  ('qwen/qwen4-max', 149, 447, 'catálogo 9820 (TrustedRouter)'),
  ('x-ai/grok-4.7', 211, 633, 'catálogo 9820 (TrustedRouter)'),
  ('openai/gpt-6.1-sol', 211, 1055, 'catálogo 9820 (TrustedRouter)'),
  ('anthropic/claude-sonnet-5.5', 211, 1055, 'catálogo 9820 (TrustedRouter)'),
  ('anthropic/claude-opus-5.6', 422, 2110, 'catálogo 9820 (TrustedRouter)')
on conflict (model) do nothing;
