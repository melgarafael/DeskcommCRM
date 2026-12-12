/**
 * Config LLM por org, pós-fusão (PORT-NOTES): a credencial BYOK vive em
 * `ai_provider_credentials` do CRM (AES-256-GCM via lib/crypto/aes_gcm — colunas
 * api_key_encrypted/api_key_iv/api_key_tag) e os knobs de modelo/params vivem em
 * `organizations.settings->'llm'`. Sem BYOK, o fallback é a chave de plataforma
 * do env (ANTHROPIC_API_KEY ou OPENAI_API_KEY, conforme o provider). O plaintext da chave
 * existe apenas em memória do processo no instante da chamada; nunca em log.
 *
 * O TETO **não** mora mais no jsonb: desde a migration 0159 ele é
 * `ai_budgets` (teto, modo, carência, limiar), lido aqui pelo mesmo round-trip
 * via `left join`. Era o defeito de origem — a tela editava `ai_budgets` e o
 * enforcement lia `settings.llm.monthly_budget_cents`, então quem preenchia a
 * tela acreditava estar protegido e não estava.
 *
 * A config é lida do DB A CADA chamada (resolveOrgLlmConfig) — trocar modelo/
 * provider/teto é UPDATE na config, sem restart nem deploy.
 */
import type pg from 'pg';

import { lerLoginCodexRenovandoSeProxima } from '@/lib/ai/credenciais/login-codex';
import { lerLoginGeminiRenovandoSeProxima, type TokensDoGemini } from '@/lib/ai/credenciais/login-gemini';
import { PROVEDOR_GEMINI_ASSINATURA, PROVEDOR_POR_ASSINATURA } from '@/lib/ai/pontos/provedores';
import { PROVEDOR_DE_RESERVA_DA_ASSINATURA } from '@/lib/ai/pontos/reserva-da-assinatura';
import { marcasDeVisaoDe } from '@/lib/ai/pontos/visao-da-organizacao';
import type { TokensDoCodex } from '@/lib/ai/pontos/pkce-da-assinatura';
import { z } from 'zod';

import { byteaToBuffer, decryptKey } from '@/lib/crypto/aes_gcm';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  LIMIAR_PADRAO_PCT,
  normalizarChaveDeOrcamento,
  normalizarModoDeOrcamento,
  type ChaveDeOrcamento,
  type ModoDeOrcamento,
} from './orcamento';
import type { RaciocinioDeepseek } from './providers';
import { ESQUEMA_SEM_PADRAO_PADRAO, type CacheTtl } from './stable-prefix';

/** Config da camada LLM montada do env validado (padrão crmEdgeConfigFromEnv). */
export interface LlmEdgeConfig {
  somenteCredencialDaEmpresa?: true;
  /** chave de plataforma (fallback quando a org não tem BYOK). Opcional no boot. */
  anthropicApiKey?: string;
  /**
   * Mesma ideia para OpenAI. Existia só a da Anthropic, e isso quebrava a
   * transcrição de áudio: o Whisper é da OpenAI, mas a org que usa Anthropic
   * como provedor de chat não tem credencial OpenAI cadastrada — e o
   * instalador coleta OPENAI_API_KEY justamente para isso. Sem este fallback
   * a chave do instalador não chegava a lugar nenhum.
   */
  openaiApiKey?: string;
  /**
   * Mesma ideia para a OpenRouter — e o buraco era pior, porque o instalador
   * passou a OFERECER OpenRouter como primeira opção. Quem escolhia e não
   * cadastrava chave da Anthropic tinha `LlmNotConfiguredError` em tudo que
   * passa por este seam, com a mensagem de erro mandando cadastrar justamente
   * as duas chaves que ele decidiu não usar. Na derivação de mídia o desfecho
   * era mudo: 5 tentativas, `media_derived_status='failed'`, zero avisos.
   */
  openrouterApiKey?: string;
  /**
   * TTL do prefixo estável de cache (knob LLM_CACHE_TTL). Opcional para quem
   * monta a config na mão (testes) — o seam aplica a doutrina '1h' quando ausente.
   */
  cacheTtl?: CacheTtl;
  /**
   * Toggle do raciocínio (thinking) da DeepSeek — knob DEEPSEEK_THINKING.
   * Ausente = `'provider'`: o provedor decide (raciocínio LIGADO). Só a
   * DeepSeek lê este valor; os outros provedores não passam por essa fábrica.
   */
  deepseekThinking?: RaciocinioDeepseek;
  /**
   * Knob LLM_TOOL_SCHEMA_SEM_PADRAO: tira o `pattern` que só repete o `format`
   * do esquema das ferramentas no fio. Ausente = `ESQUEMA_SEM_PADRAO_PADRAO`
   * (stable-prefix.ts), o único default.
   */
  esquemaSemPadrao?: boolean;
  /**
   * `AI_BUDGET_ENFORCEMENT` já normalizado — o kill switch do operador da
   * instalação. Ausente = `'on'`, e `'on'` NÃO LIGA NADA: significa apenas
   * "respeite o que cada organização escolheu". A chave só sabe AFROUXAR.
   *
   * Vive aqui, e não lida de `process.env` dentro do seam, porque a camada tem
   * um dono de env por processo: o app (`lib/env.ts`) e o worker
   * (`lib/agent-engine/env.ts`) montam esta config, e `loadEnv` do worker
   * REMOVE o que o schema dele não declara. Uma leitura direta de
   * `process.env` aqui pareceria funcionar no app e sumiria no worker — que é
   * exatamente onde a IA gasta.
   */
  budgetEnforcement?: ChaveDeOrcamento;
}

/**
 * ⚠️ `OPENAI_API_KEY` entra aqui, e não entrava antes — o campo `openaiApiKey`
 * existia no tipo e era lido em `resolveOrgLlmConfig`, mas NENHUM caminho do
 * agente o preenchia (só o worker de transcrição de áudio montava a config na
 * mão). O efeito: numa instalação com a chave da OpenAI no `.env`, um agente com
 * modelo OpenAI caía em `LlmNotConfiguredError` — a chave estava lá, coletada
 * pelo instalador, e o turno morria como se não estivesse. Um campo declarado que
 * ninguém preenche é pior que um campo ausente: faz quem lê o código concluir que
 * o caminho existe.
 */
export function llmEdgeConfigFromEnv(env: {
  ANTHROPIC_API_KEY?: string;
  OPENAI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  LLM_CACHE_TTL?: string;
  AI_BUDGET_ENFORCEMENT?: string;
  DEEPSEEK_THINKING?: string;
  LLM_TOOL_SCHEMA_SEM_PADRAO?: string;
}): LlmEdgeConfig {
  const ttl = env.LLM_CACHE_TTL ?? '1h';
  if (ttl !== '5m' && ttl !== '1h') {
    throw new Error("LLM_CACHE_TTL inválido — use '5m' ou '1h' (default 1h)");
  }
  const raciocinio = env.DEEPSEEK_THINKING ?? 'provider';
  if (raciocinio !== 'provider' && raciocinio !== 'disabled') {
    throw new Error("DEEPSEEK_THINKING inválido — use 'provider' ou 'disabled' (default provider)");
  }
  const semPadrao = env.LLM_TOOL_SCHEMA_SEM_PADRAO;
  if (semPadrao !== undefined && semPadrao !== 'on' && semPadrao !== 'off') {
    throw new Error("LLM_TOOL_SCHEMA_SEM_PADRAO inválido — use 'on' ou 'off'");
  }
  return {
    ...(env.ANTHROPIC_API_KEY ? { anthropicApiKey: env.ANTHROPIC_API_KEY } : {}),
    ...(env.OPENAI_API_KEY ? { openaiApiKey: env.OPENAI_API_KEY } : {}),
    ...(env.OPENROUTER_API_KEY ? { openrouterApiKey: env.OPENROUTER_API_KEY } : {}),
    cacheTtl: ttl,
    deepseekThinking: raciocinio,
    esquemaSemPadrao: semPadrao === undefined ? ESQUEMA_SEM_PADRAO_PADRAO : semPadrao === 'on',
    // Sem `if` de valor vazio, ao contrário das chaves acima: aqui o ausente
    // TEM um significado ('on'), e o normalizador é quem o dá. Um campo
    // opcional que some faria o seam ter de repetir o default, e dois defaults
    // é como um dos dois fica para trás.
    budgetEnforcement: normalizarChaveDeOrcamento(env.AI_BUDGET_ENFORCEMENT),
  };
}

/** Org sem credencial LLM utilizável — erro tipado, mensagem sem valores (credencial fora). */
export class LlmNotConfiguredError extends Error {
  override readonly name = 'llm_not_configured';
  constructor(somenteDaEmpresa = false) {
    super(somenteDaEmpresa
      ? 'Cadastre uma credencial ativa e validada da empresa para o provedor escolhido.'
      : 'org sem credencial LLM utilizável — cadastre uma chave BYOK ativa/validada em ai_provider_credentials ou defina ANTHROPIC_API_KEY / OPENAI_API_KEY (fallback de plataforma, conforme o provider do modelo)',
    );
  }
}

/**
 * O teto da organização, como o resolvedor o leu. É o ESTADO, nunca a decisão:
 * quem decide é `decidirOrcamento` (`./orcamento.ts`), e quem lhe entrega os
 * números é o statement do gate — não este objeto.
 *
 * ⚠️ ESTES VALORES SERVEM SÓ AO ATALHO DE CUSTO. O gate os usa para uma única
 * pergunta ("vale a pena ir ao banco?") e depois relê tudo dentro de
 * `SQL_ORCAMENTO`, que enxerga um snapshot atômico junto com os inserts.
 * Decidir sobre a cópia daqui seria decidir sobre um número mais velho que o
 * aviso que ele mesmo abriria.
 */
export interface OrcamentoDaOrg {
  modo: ModoDeOrcamento;
  /** `ai_budgets.monthly_limit_cents` — centavo de DÓLAR (ver `pricing.ts`). */
  tetoCents: number;
  efetivoEm: Date | null;
  limiarPct: number;
}

/**
 * De QUEM é a chave que o resolvedor devolveu. Mesmo vocabulário de
 * `lib/ai/embeddings/chave.ts`, que responde a mesma pergunta para embedding.
 */
export type OrigemDaChaveLlm = 'credencial_da_organizacao' | 'chave_da_instalacao';

export interface OrgLlmConfig {
  provider: string;
  /** plaintext decifrado — existe só em memória, jamais logado/persistido */
  apiKey: string;
  /**
   * `chave_da_instalacao` = a organização não tinha credencial ativa e validada
   * para o provedor (ou a escolhida foi revogada) e a escada caiu no `.env` —
   * a chave que paga a conta de TODAS as empresas desta instalação.
   *
   * Existe para quem decide PARA ONDE a chave pode ir. O endereço de um ponto
   * (`ai_purpose_bindings.base_url`) é escolhido por quem administra a
   * organização; a chave da instalação não pode acompanhá-lo (decisão 22-a do
   * dono do produto). Antes deste campo, o único jeito de saber era comparar o
   * plaintext com as chaves do `.env`, e cada caminho fazia a sua comparação.
   */
  origemDaChave: OrigemDaChaveLlm;
  defaultModel: string | null;
  params: Record<string, unknown>;
  enabledModels: string[];
  orcamento: OrcamentoDaOrg;
  /**
   * `null` = a leitura do orçamento foi normal. Não-nulo = a causa, já pronta
   * para log, de o resolvedor ter caído na query legada.
   *
   * UM campo e não um par `boolean` + `string`: dois campos que só fazem
   * sentido juntos são dois campos que podem discordar. Não-nulo já significa
   * "indisponível", e ainda carrega o PORQUÊ — que é o que separa falhar
   * ABERTO na informação de falhar em silêncio.
   */
  orcamentoIndisponivelPorque: string | null;
  /**
   * O endereço da PRÓPRIA credencial, e só o provedor personalizado (#1642) tem
   * um (`ai_provider_credentials.base_url`). `null` nos nativos: o endpoint deles
   * é intrínseco.
   *
   * Lido numa query SEPARADA e só quando o provider é `custom`: o resolvedor
   * nunca pode cair por schema atrasado num clone que ainda não aplicou a 0413,
   * nenhum provedor nativo paga o preço de uma coluna nova.
   */
  baseUrl: string | null;
  /**
   * `settings.llm.vision_models` — os modelos que ESTA organização declarou
   * capazes de ler imagem no provedor de endpoint próprio (#5523).
   *
   * Vazio = a empresa nunca declarou nada. É `string[]` e não um mapa
   * `id → boolean` porque ausência já significa "não enxerga": o segundo estado
   * não carregaria informação. A marca é LIDA aqui, no mesmo parse que já
   * acontece a cada chamada, e não numa query nova — quem pergunta é a
   * derivação de mídia, que já recebe este objeto.
   */
  visionModels: string[];
}

// Leitura DEFENSIVA de organizations.settings->'llm' (jsonb livre): campo com
// shape errado cai no default, nunca derruba o turno.
//
// `monthly_budget_cents` SAIU daqui (migration 0159): o teto deixou de morar
// num escalar de jsonb livre lido por dois `.catch()` — onde valor com forma
// errada virava `null` e `null` era ilimitado, isto é, o campo que protegia
// falhava ABERTO por construção — e passou a morar em `ai_budgets`, com CHECK,
// tela, RLS e auditoria. Os demais `.catch()` ficam: são a defesa certa para o
// que continua sendo jsonb livre.
const llmSettingsSchema = z
  .object({
    provider: z.string().min(1).catch('anthropic'),
    default_model: z.string().min(1).nullable().catch(null),
    params: z.record(z.string(), z.unknown()).catch({}),
    enabled_models: z.array(z.string()).catch([]),
  })
  .passthrough()
  .catch({
    provider: 'anthropic',
    default_model: null,
    params: {},
    enabled_models: [],
  });

/**
 * A leitura em UMA ida ao banco: os knobs de jsonb e o teto, `left join` na PK
 * de uma tabela de uma linha por organização — o mesmo round-trip que a query
 * anterior fazia sozinha.
 *
 * `left join` e nunca `join`: NENHUM gatilho de `organizations` semeia
 * `ai_budgets` (os produtores são o gatilho de `llm_calls`, os dois backfills
 * do baseline e o PATCH da tela). Um `join` faria organização sem linha
 * desaparecer da consulta e o resolvedor concluir "organização inexistente" —
 * derrubando toda chamada de IA dela.
 */
const SQL_CONFIG_COM_ORCAMENTO = `
  select o.settings->'llm'            as llm,
         b.monthly_limit_cents        as teto,
         b.enforcement_mode           as modo,
         b.enforcement_effective_at   as efetivo_em,
         b.alarm_threshold_pct        as limiar_pct
    from organizations o
    left join ai_budgets b on b.organization_id = o.id
   where o.id = $1`;

/** A query de antes da 0159 — a rede quando o schema do clone está atrasado. */
const SQL_CONFIG_LEGADO = `select settings->'llm' as llm from organizations where id = $1`;

interface LinhaDeConfig {
  llm: unknown;
  teto?: number | string | null;
  modo?: string | null;
  efetivo_em?: Date | null;
  limiar_pct?: number | string | null;
}

const ORCAMENTO_DESLIGADO: OrcamentoDaOrg = {
  modo: 'off',
  tetoCents: 0,
  efetivoEm: null,
  limiarPct: LIMIAR_PADRAO_PCT,
};

/**
 * O erro do Postgres em uma linha, para log. Leva o SQLSTATE porque é ele que
 * separa "o clone não aplicou o apêndice" (`42703`) de "o banco caiu" — e a
 * frase tranquilizadora ("orçamento indisponível") sem a causa manda a próxima
 * pessoa investigar do zero.
 */
function causaDoBanco(err: unknown): string {
  const codigo = (err as { code?: unknown } | null)?.code;
  const texto = err instanceof Error ? err.message : String(err);
  return `${typeof codigo === 'string' ? codigo : 'sem_sqlstate'}: ${texto}`.slice(0, 300);
}

/**
 * Resolve a config LLM da org: knobs de organizations.settings->'llm' + credencial
 * BYOK mais recente ativa/validada de ai_provider_credentials (decifrada com
 * aes_gcm). Sem BYOK → fallback cfg.anthropicApiKey (só anthropic). Sem nada →
 * LlmNotConfiguredError. Chamada a cada run — troca de config vale no run seguinte.
 */
/**
 * Override por-turno vindo da versão PUBLICADA do agente (Fase 2B): a tela
 * escolhe provider e credencial ESPECÍFICA; sem override, vale a config da org
 * (settings.llm + credencial mais recente do provider).
 */
export interface LlmResolveOverride {
  provider?: string;
  credentialId?: string | null;
  /**
   * A RESERVA DE MODELO que a versão publicada do agente aponta (#4600), de
   * QUALQUER provedor cadastrado. Opcional e ausente por padrão: quem não
   * configura nada fica com o comportamento de antes, byte a byte. O par não é
   * resolvido aqui — a decisão de cair é da política pura
   * (`lib/ai/pontos/reserva-da-assinatura.ts`), e o seam só a executa.
   */
  reservaDeModelo?: { provider: string; model: string } | null;
}

export async function resolveOrgLlmConfig(
  db: pg.Pool,
  cfg: LlmEdgeConfig,
  organizationId: string,
  override?: LlmResolveOverride,
): Promise<OrgLlmConfig> {
  // ⚠️ O RESOLVEDOR NUNCA LANÇA POR SCHEMA DESATUALIZADO.
  //
  // `hostgator-setup-kit/update.sh` aplica o baseline com `|| true` e SEM
  // `ON_ERROR_STOP`, e só depois sobe a imagem nova. Um apêndice parcialmente
  // aplicado deixa a imagem nova consultando uma coluna que não existe — e um
  // throw aqui derrubaria TODA chamada de LLM de TODA organização daquele
  // clone, que é pior do que o estrangulamento que este trabalho existe para
  // evitar. É a mesma lei que o CLAUDE.md já escreve para a marca
  // ("Resolvedor NUNCA lança"), aplicada onde ela também vale.
  //
  // Uma query no caminho feliz; duas só no caminho quebrado. E a queda é
  // ABERTA NA AÇÃO (modo 'off' ⇒ ninguém é bloqueado por um erro de leitura) e
  // ABERTA NA INFORMAÇÃO (`orcamentoIndisponivelPorque` carrega a causa até o
  // log do seam) — nunca a frase tranquilizadora sozinha.
  let rows: LinhaDeConfig[];
  let orcamentoIndisponivelPorque: string | null = null;
  try {
    ({ rows } = await db.query<LinhaDeConfig>(SQL_CONFIG_COM_ORCAMENTO, [organizationId]));
  } catch (err) {
    orcamentoIndisponivelPorque = causaDoBanco(err);
    ({ rows } = await db.query<LinhaDeConfig>(SQL_CONFIG_LEGADO, [organizationId]));
  }
  if (rows.length === 0) {
    throw new Error('organização inexistente ao resolver config LLM');
  }
  const linha = rows[0];
  const settings = llmSettingsSchema.parse(linha?.llm ?? {});
  const provider = override?.provider ?? settings.provider;

  // Organização sem linha em `ai_budgets` cai aqui com tudo nulo, e o
  // normalizador resolve `modo` para 'off'. NULO É SEMPRE A RESPOSTA MAIS
  // FROUXA — em toda coluna, em todo caminho deste arquivo.
  const orcamento: OrcamentoDaOrg =
    orcamentoIndisponivelPorque !== null
      ? ORCAMENTO_DESLIGADO
      : {
          modo: normalizarModoDeOrcamento(linha?.modo),
          tetoCents: Number(linha?.teto ?? 0),
          efetivoEm: linha?.efetivo_em ?? null,
          limiarPct: Number(linha?.limiar_pct ?? LIMIAR_PADRAO_PCT),
        };

  // ═══ A ASSINATURA NÃO TEM CHAVE — E CAI SOZINHA NA QUE TEM (#1639) ═══
  //
  // Este provedor lê o par de tokens da empresa pelo leitor próprio
  // (`lerLoginCodexRenovandoSeProxima`), que ainda renova antes de devolver
  // quando a janela de 8 dias abriu — com `userId: null`, porque ninguém pediu
  // aquela renovação. Sem linha utilizável (módulo da instalação fora, login
  // desconectado, envelope que não abre), a chamada NÃO morre: a RESERVA
  // assume, resolvendo o provedor `openai` pela escada de sempre (credencial
  // da organização, senão o `.env` da instalação). Sem nenhuma das duas a
  // escada termina em `LlmNotConfiguredError` — o erro de sempre, sem inventar
  // outro.
  if (provider === PROVEDOR_POR_ASSINATURA) {
    let tokens: TokensDoCodex | null = null;
    try {
      tokens = await lerLoginCodexRenovandoSeProxima({ admin: createAdminClient(), orgId: organizationId });
    } catch {
      // "Resolvedor nunca lança": se o Supabase não responder, a assinatura
      // está indisponível — e indisponível é justamente o caso que a reserva
      // existe para atender.
      tokens = null;
    }
    if (tokens !== null) {
      return {
        provider,
        apiKey: tokens.access_token,
        baseUrl: null,
        origemDaChave: 'credencial_da_organizacao',
        defaultModel: settings.default_model ?? null,
        visionModels: marcasDeVisaoDe(linha?.llm),
        params: settings.params,
        enabledModels: settings.enabled_models,
        orcamento,
        orcamentoIndisponivelPorque,
      };
    }
    return resolveOrgLlmConfig(db, cfg, organizationId, {
      ...override,
      provider: PROVEDOR_DE_RESERVA_DA_ASSINATURA,
      // A reserva é a chave da EMPRESA (ou a da instalação), nunca a linha do
      // login: `credentialId` apontando para ela tentaria decifrar o JSON dos
      // tokens como chave de API — a recusa que a 04x/1672 já tem por outra
      // porta, repetida aqui por não haver porta única.
      credentialId: null,
    });
  }

  // ═══ A CONTA GOOGLE (#6056): leitor próprio, outro fabricante ═══
  //
  // A linha de `google-assinatura` guarda um PAR DE TOKENOS, não chave — por
  // isso `loadCredential` a recusa e quem lê é `login-gemini.ts`, que renova na
  // janela e devolve o access token. Sem login utilizável a escada termina no
  // erro de sempre (`LlmNotConfiguredError`): NÃO se cai na reserva do ChatGPT,
  // porque trocar de fabricante em silêncio é pior do que dizer que falta
  // conectar a conta.
  if (provider === PROVEDOR_GEMINI_ASSINATURA) {
    let tokens: TokensDoGemini | null = null;
    try {
      tokens = await lerLoginGeminiRenovandoSeProxima({
        admin: createAdminClient(),
        orgId: organizationId,
        userId: null,
      });
    } catch {
      // "Resolvedor nunca lança": banco fora = conta indisponível = não
      // configurado, que é o erro que a escada já sabe devolver.
      tokens = null;
    }
    if (tokens === null) throw new LlmNotConfiguredError(true);
    return {
      provider,
      apiKey: tokens.access_token,
      baseUrl: null,
      origemDaChave: 'credencial_da_organizacao',
      defaultModel: settings.default_model ?? null,
      visionModels: marcasDeVisaoDe(linha?.llm),
      params: settings.params,
      enabledModels: settings.enabled_models,
      orcamento,
      orcamentoIndisponivelPorque,
    };
  }

  // Credencial: a ESCOLHIDA na versão publicada quando houver (ainda exigindo
  // ativa+validada — publish valida, mas a credencial pode ser revogada depois);
  // senão a mais recente ativa/validada do provider. Sempre escopada pela org.
  const { rows: credRows } = override?.credentialId
    ? await db.query<{
        id: string;
        api_key_encrypted: unknown;
        api_key_iv: unknown;
        api_key_tag: unknown;
      }>(
        // O CAMPO POR credentialId (#1672, item 9): a busca filtrava só por
        // empresa + id, SEM `provider`. Um vínculo apontando para a linha do
        // login por assinatura decifraria o JSON dos tokens e o mandaria como
        // CHAVE DE API. Com o filtro, e com o do caminho de baixo, a linha do
        // login é invisível para o resolvedor — ligado ou desligado o
        // interruptor da instalação — e só o leitor próprio
        // (`lib/ai/credenciais/login-codex.ts`) a enxerga.
        `select id, api_key_encrypted, api_key_iv, api_key_tag
         from ai_provider_credentials
         where organization_id = $1 and id = $2
           and provider <> '${PROVEDOR_POR_ASSINATURA}'
           and is_active and validated_at is not null
         limit 1`,
        [organizationId, override.credentialId],
      )
    : await db.query<{
        id: string;
        api_key_encrypted: unknown;
        api_key_iv: unknown;
        api_key_tag: unknown;
      }>(
        // Mesma recusa do caminho de cima, pela outra porta (#1672, item 9):
        // se um dia `settings.llm.provider` apontar para o provedor de login,
        // esta query devolveria o par de tokens como se fosse chave.
        `select id, api_key_encrypted, api_key_iv, api_key_tag
         from ai_provider_credentials
         where organization_id = $1 and provider = $2
           and provider <> '${PROVEDOR_POR_ASSINATURA}'
           and is_active and validated_at is not null
         order by created_at desc
         limit 1`,
        [organizationId, provider],
      );

  let apiKey: string;
  // Atribuída junto com a chave, em cada degrau: a origem é um fato de QUAL
  // ramo escolheu a chave, e só este ponto sabe isso sem adivinhar.
  let origemDaChave: OrigemDaChaveLlm;
  const cred = credRows[0];
  if (cred !== undefined) {
    apiKey = decryptKey({
      ciphertext: byteaToBuffer(cred.api_key_encrypted),
      iv: byteaToBuffer(cred.api_key_iv),
      tag: byteaToBuffer(cred.api_key_tag),
    });
    origemDaChave = 'credencial_da_organizacao';
  } else if (cfg.somenteCredencialDaEmpresa) {
    throw new LlmNotConfiguredError(true);
  } else if (provider === 'anthropic' && cfg.anthropicApiKey) {
    apiKey = cfg.anthropicApiKey;
    origemDaChave = 'chave_da_instalacao';
  } else if (provider === 'openai' && cfg.openaiApiKey) {
    apiKey = cfg.openaiApiKey;
    origemDaChave = 'chave_da_instalacao';
  } else if (provider === 'openrouter' && cfg.openrouterApiKey) {
    apiKey = cfg.openrouterApiKey;
    origemDaChave = 'chave_da_instalacao';
  } else {
    throw new LlmNotConfiguredError();
  }

  // O ENDEREÇO do provedor personalizado (#1642), na mesma linha da chave que
  // acima. Query separada e condicionada ao provider: se o clone ainda não
  // aplicou a 0413, só este caminho novo sente a falta (o erro vira `null` e o
  // registry recusa a chamada com a frase certa) — os quatro nativos seguem sem
  // tocar numa coluna que ainda não existe.
  let baseUrl: string | null = null;
  if (provider === "custom" && cred !== undefined) {
    try {
      const { rows: urlRows } = await db.query<{ base_url: string | null }>(
        `select base_url from ai_provider_credentials where id = $1 and organization_id = $2 limit 1`,
        [cred.id, organizationId],
      );
      baseUrl = urlRows[0]?.base_url ?? null;
    } catch {
      baseUrl = null;
    }
  }

  return {
    provider,
    apiKey,
    baseUrl,
    origemDaChave,
    defaultModel: settings.default_model ?? null,
    params: settings.params,
    enabledModels: settings.enabled_models,
    // Marca de visão da ORGANIZAÇÃO (#5523): mora no mesmo jsonb, não em
    // `ai_models` (catálogo da instalação, que vale para todas as empresas).
    visionModels: marcasDeVisaoDe(linha?.llm),
    orcamento,
    orcamentoIndisponivelPorque,
  };
}

/**
 * A EMPRESA TEM CHAVE DE RESERVA? — o `temChaveDeReserva` da política da queda
 * (`decidirQuedaDoProvedor`), respondido pela própria escada de resolução em
 * vez de por um SELECT solto.
 *
 * `true` = resolve o provedor `openai` desta organização (credencial da
 * empresa, e senão o `.env` da instalação). `false` = `LlmNotConfiguredError`,
 * o mesmo erro que a chamada encontraria sem a reserva.
 *
 * É a pergunta de quem está prestes a perder a assinatura: se ela for `false`,
 * não há para onde cair e a conversa passa para um humano (item 3 da issue) —
 * decisão tomada a partir do motivo, nunca aqui.
 */
export async function temChaveDeReserva(
  db: pg.Pool,
  cfg: LlmEdgeConfig,
  organizationId: string,
): Promise<boolean> {
  try {
    const reserva = await resolveOrgLlmConfig(db, cfg, organizationId, {
      provider: PROVEDOR_DE_RESERVA_DA_ASSINATURA,
      credentialId: null,
    });
    return reserva.apiKey.length > 0;
  } catch {
    return false;
  }
}

/**
 * A empresa tem a IA de sempre? A MESMA pergunta que a chamada dela faz antes de
 * sair (`runModelCall` começa por `resolveOrgLlmConfig`): sem chave utilizável,
 * ela nunca responde.
 *
 * É o portão do Jev roteando sozinho (decisão B do mantenedor, doc 89, que
 * mantém a R2 do DEC-012): sem a IA de sempre, o modo sob demanda não liga e
 * vale a regra de hoje. Qualquer falha vale "não tem" — falha FECHADA na ação
 * (o Jev não passa a rotear sozinho por um erro de leitura) e ABERTA na
 * informação: o turno segue em comparação, chama a IA de sempre, e é a
 * chamada dela que registra o motivo (`intent-classifier: falha ao classificar`).
 */
export async function temIaDeSempre(
  db: pg.Pool,
  cfg: LlmEdgeConfig,
  organizationId: string,
  provider?: string | null,
): Promise<boolean> {
  try {
    await resolveOrgLlmConfig(db, cfg, organizationId, provider ? { provider } : undefined);
    return true;
  } catch {
    return false;
  }
}
