-- manifest: **Catálogo da Flatkey.** Agregador OpenAI-compatível como a AI/ML API (9475), pela mesma fábrica `@ai-sdk/openai` com `.chat()` e pelo vocabulário aberto de `provider` da 0127. Quatro modelos com ids e preço conferidos nas páginas públicas dos modelos em 2026-12-23.
-- ============================================================================
-- 9790: CATÁLOGO DA FLATKEY
--
-- A Flatkey é um agregador OpenAI-compatível: uma chave dá acesso a modelos de
-- vários fabricantes, com saldo pré-pago (cartão, ou Pix no Brasil). Entra pela
-- mesma fábrica `@ai-sdk/openai` (`.chat()`), sem SDK novo, com endpoint fixo em
-- `https://router.flatkey.ai/v1`.
--
-- ## Procedência dos ids e dos preços (NÃO foram inventados)
--
--   A página pública de cada modelo, https://flatkey.ai/models/<id>, consultada
--   em 2026-12-23. Dólares POR MILHÃO de tokens, convertidos para CENTAVOS por
--   milhão:
--
--     deepseek-v4-1-flash-1214   0,12 /  0,48  US$/1M  →   12 /   48
--     glm-5.4                    1,12 /  3,52  US$/1M  →  112 /  352
--     qwen4-max                  1,20 /  3,60  US$/1M  →  120 /  360
--     kimi-k3.1-pro              2,00 / 10,00  US$/1M  →  200 / 1000
--
-- O DeepSeek custa o DOBRO das 01:00 às 04:00 e das 06:00 às 10:00 UTC, de
-- segunda a sexta (em Brasília, 22h à 1h de domingo a quinta e 3h às 7h de segunda
-- a sexta). `ai_pricing` guarda um preço só por modelo, então fica o preço de fora
-- do pico, e o custo que o CRM mostra sai menor que o real nessas horas.
--
-- Contexto, ferramentas e imagem são os que cada fabricante publica para o modelo.
-- `supports_vision` é obrigatório aqui porque a Flatkey está em `ROTEADORES`
-- (`lib/agent-engine/edge/llm/capabilities.ts`) e os ids dela não trazem o
-- prefixo do fabricante: sem a coluna, foto de cliente não seria lida.
--
-- Sem `is_default_for_provider`: a escolha recai no mais barato com ferramentas
-- (`escolherModeloDoProvedor`), como na Requesty e na OpenRouter.
--
-- Idempotente: `on conflict do update`. Sem coluna nova, sem função, sem
-- backfill de dado existente.
-- ============================================================================

insert into public.ai_models
  (provider, model_id, display_name, description, context_window,
   input_price_per_million_cents, output_price_per_million_cents,
   supports_tools, supports_vision)
values
  ('flatkey', 'deepseek-v4-1-flash-1214', 'DeepSeek V4.1 Flash (Flatkey)',
   'O mais barato dos quatro, para atendimento de volume. Enxerga imagem.',
   1000000, 12, 48, true, true),
  ('flatkey', 'glm-5.4', 'GLM 5.4 (Flatkey)',
   'Contexto longo, para conversas com muitas ferramentas. Enxerga imagem.',
   1000000, 112, 352, true, true),
  ('flatkey', 'qwen4-max', 'Qwen4 Max (Flatkey)',
   'O maior da linha Qwen, com contexto longo. Enxerga imagem.',
   1000000, 120, 360, true, true),
  ('flatkey', 'kimi-k3.1-pro', 'Kimi K3.1 Pro (Flatkey)',
   'O maior da linha Kimi, com contexto longo. Enxerga imagem.',
   1048576, 200, 1000, true, true)
on conflict (provider, model_id) do update set
  display_name = excluded.display_name,
  description = excluded.description,
  context_window = excluded.context_window,
  input_price_per_million_cents = excluded.input_price_per_million_cents,
  output_price_per_million_cents = excluded.output_price_per_million_cents,
  supports_tools = excluded.supports_tools,
  supports_vision = excluded.supports_vision;

-- O preço nasce aqui, como no bloco da AI/ML API (9475). Nenhum destes ids é de
-- outro provedor do catálogo; `do nothing` não pisa na linha que um clone já tem.
insert into public.ai_pricing
  (model, prompt_cents_per_million_tokens, completion_cents_per_million_tokens, notes)
values
  ('deepseek-v4-1-flash-1214',  12,   48, 'catálogo 9790 (Flatkey), fora do horário de pico'),
  ('glm-5.4',                  112,  352, 'catálogo 9790 (Flatkey)'),
  ('qwen4-max',                120,  360, 'catálogo 9790 (Flatkey)'),
  ('kimi-k3.1-pro',            200, 1000, 'catálogo 9790 (Flatkey)')
on conflict (model) do nothing;
