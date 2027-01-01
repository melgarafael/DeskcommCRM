/**
 * Zod schemas for /app/settings/* server actions and routes (EPIC-10).
 *
 * - profileSchema: persisted to auth.users.raw_user_meta_data
 * - tenantSchema: persisted to organizations row + organizations.settings jsonb
 * - notificationPrefsSchema: STUB (notification_prefs table not yet migrated)
 * - pipelineConfigPatchSchema: pipeline vocabulary + settings.fields + settings.lost_reasons
 */
import { z } from "zod";

import { ehHexValido } from "@/lib/branding/rampa";
import { normalizarTag, normalizarTags } from "@/lib/contacts/tag-normalizada";
import { IDIOMAS } from "@/lib/i18n/idiomas";
import { DIAS_MAXIMO_DO_RECORTE } from "@/lib/kanban/recorte-de-encerrados";
import { DIAS_MAXIMO_PARA_REABRIR } from "@/lib/leads/janela-do-perdido";
import {
  ICONES_DE_ATALHO,
  MAX_ATALHOS,
  MODOS_DE_DISCAGEM,
  modeloAceito,
  TAMANHO_MAXIMO_DO_MODELO,
  TAMANHO_MAXIMO_DO_ROTULO,
} from "@/lib/leads/atalhos-do-card";
import {
  MAX_CARACTERES_DA_CATEGORIA_DE_PERDA,
  MAX_CATEGORIAS_DE_PERDA,
} from "@/lib/schemas/leads";
import { MOEDAS_SERVIDAS } from "@/lib/money";
import { lerIdPublicoDoAvatar, ROTA_DO_AVATAR } from "@/lib/profile/avatar";

import { conversationTagSchema } from "./messaging";
import { mostrarQuandoSchema } from "./mostrar-quando";

/**
 * Os idiomas que a interface REALMENTE serve.
 *
 * A fonte é `lib/i18n/idiomas`, para a validação e o dicionário não divergirem:
 * um idioma aceito aqui e desconhecido lá cairia no padrão em silêncio.
 */
const LOCALES = IDIOMAS;

/**
 * G6-02: organizations.settings.ai_dispatch_mode (edge-contract do Vendaval).
 * 'native' (default) = o dispatcher de IA deste repo processa os eventos
 * ai_agent.dispatch_requested. 'external' = o tenant delega o dispatch ao
 * runtime externo (Vendaval); o dispatcher nativo PULA o evento sem tocá-lo.
 * `.catch("native")` normaliza chave ausente/null/inválida para o default seguro.
 */
export const AI_DISPATCH_MODES = ["native", "external"] as const;
export type AiDispatchMode = (typeof AI_DISPATCH_MODES)[number];
export const aiDispatchModeSchema = z.enum(AI_DISPATCH_MODES).catch("native");

/**
 * G3-05: vocabulário canônico de tags de conversa, persistido em
 * organizations.settings.canonical_conversation_tags (spec 13 §3.3 — org-scoped,
 * não pipeline-scoped). Schema declarativo; usado para validar o que o inbox lê
 * como sugestões.
 */
export const canonicalConversationTagsSchema = z
  .array(conversationTagSchema)
  .max(50)
  .transform((tags) => Array.from(new Set(tags)))
  .catch([]);
export type CanonicalConversationTags = z.infer<typeof canonicalConversationTagsSchema>;
export type Locale = (typeof LOCALES)[number];

/**
 * "Sigo minha empresa" — a ausência de preferência, com um valor para ela.
 *
 * Sem isto, quem abrisse o perfil por qualquer motivo (trocar o fuso, o nome)
 * sairia de lá com uma preferência de idioma que nunca escolheu: o seletor
 * mostraria o idioma em vigor e o salvar o gravaria como decisão pessoal. A
 * partir daí, trocar o idioma da empresa não alcançaria mais essa pessoa — e
 * ninguém entenderia por quê.
 */
export const SEM_PREFERENCIA_DE_IDIOMA = "auto";

export const profileSchema = z.object({
  full_name: z.string().min(1).max(120).nullable().optional(),
  locale: z.enum([...LOCALES, SEM_PREFERENCIA_DE_IDIOMA]),
  timezone: z.string().min(1).max(64),
  avatar_url: z
    .union([
      // O link colado à mão continua valendo — é a porta antiga, e quem já tem
      // URL não perde nada.
      z.string().url().max(2048),
      // E o arquivo ENVIADO pelo Perfil grava a URL SAME-ORIGIN da própria
      // instalação (`/api/v1/profile/avatar/<usuário>.<arquivo>`), que não é uma
      // URL absoluta. Sem este ramo, o «Salvar» do formulário — que reenvia o
      // `avatar_url` já gravado — recusaria com `validation_failed` a foto que a
      // própria tela acabou de subir.
      z
        .string()
        .max(2048)
        .refine(
          (valor) =>
            valor.startsWith(ROTA_DO_AVATAR) &&
            lerIdPublicoDoAvatar(valor.slice(ROTA_DO_AVATAR.length)) !== null,
          { message: "avatar_url_invalido" },
        ),
    ])
    .or(z.literal("").transform(() => null))
    .nullable()
    .optional(),
});
export type ProfileInput = z.infer<typeof profileSchema>;

/**
 * As moedas servidas vêm de `lib/money`, pelo mesmo motivo que os idiomas vêm
 * de `lib/i18n/idiomas`: com duas listas, uma moeda aceita aqui e ausente do
 * seletor vira um valor que ninguém consegue mais escolher de volta.
 */
const MOEDAS = MOEDAS_SERVIDAS;

export const tenantSchema = z.object({
  display_name: z.string().min(1).max(120),
  legal_name: z.string().min(1).max(200),
  cnpj: z
    .string()
    .max(20)
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null)),
  /**
   * O país da organização (issue #1033): ISO-3166 alpha-2, maiúsculas, `null` =
   * Brasil. É a MESMA régua do CHECK `organizations_country_check` da migration
   * 0277 — a validação de aplicação e a do banco não podem divergir, ou a tela
   * aceita o que o banco recusa (e o erro chega como 500 em vez de formulário).
   * Aqui NÃO se valida se o país tem perfil revisado: quem oferece a lista é
   * `paisesOferecidos()` (`lib/legal/perfil-do-pais.ts`), e o valor que chega é
   * conferido contra ela um degrau antes de gravar — país sem lei revisada não
   * entra nem por API.
   */
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null)),
  timezone: z.string().min(1).max(64),
  locale: z.enum(LOCALES),
  currency: z.enum(MOEDAS),
  media_retention_days: z.coerce.number().int().min(30).max(3650),
  /**
   * Interruptor da limpeza automática de mídia antiga (issue #1534, migration
   * 0557). `true` é o padrão do banco, para a organização que já existia e para
   * a nova: a limpeza roda desde a 0432. Quem desliga é a tela; quem aplica é a
   * função do banco. Sem este campo a tela prometeria o que a coluna não grava.
   */
  media_retention_enforced: z.boolean(),
  dpo_email: z
    .string()
    .email()
    .max(200)
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null)),
  privacy_policy_url: z
    .string()
    .url()
    .max(2048)
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null)),
});
export type TenantInput = z.infer<typeof tenantSchema>;

export const NOTIFICATION_CATEGORIES = [
  "lead_assigned",
  "lead_won",
  "lead_lost",
  "mention",
] as const;
export const NOTIFICATION_CHANNELS = ["email", "in_app", "push"] as const;

export const notificationPrefsSchema = z.object({
  prefs: z.array(
    z.object({
      category: z.enum(NOTIFICATION_CATEGORIES),
      channel: z.enum(NOTIFICATION_CHANNELS),
      enabled: z.boolean(),
    }),
  ),
});
export type NotificationPrefsInput = z.infer<typeof notificationPrefsSchema>;

/**
 * A CHAVE de um campo personalizado do funil — a mesma régua da ESCRITA
 * (`customFieldSchema.key`) e a mesma que qualquer leitura por chave precisa.
 *
 * Exportada (issue #3221) porque a rota `GET /api/v1/agenda/datas-dos-negocios`
 * recebe a chave na querystring e a interpola num caminho jsonb do PostgREST
 * (`custom_fields->>campo`): sem a régua, um `campo` com vírgula ou ponto vira
 * SINTAXE de filtro, e não nome de campo. Duas cópias da regex divergiriam no
 * dia em que uma delas mudasse — por isso é a mesma constante.
 */
export const chaveDeCampoDoFunilSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z][a-z0-9_]*$/i, "Use letras, números e underscore");

export const customFieldSchema = z.object({
  key: chaveDeCampoDoFunilSchema,
  label: z.string().min(1).max(80),
  type: z.enum([
    "text",
    "textarea",
    "number",
    "currency",
    "date",
    "select",
    "multiselect",
    "searchable_select",
    "boolean",
    "email",
    "phone",
    "url",
    "file",
  ]),
  required: z.boolean().optional(),
  /**
   * A QUE PERTENCE O CAMPO (issue #2791): ao NEGÓCIO (`negocio`) ou ao CONTATO
   * (`contato`).
   *
   * A AUSÊNCIA é `negocio` — o comportamento de sempre: toda definição que já
   * existe aparece no card e no dossiê do negócio e é gravada em
   * `crm_leads.custom_fields`. `contato` tira o campo do card e o leva para a
   * ficha do contato, cujo valor mora em `contacts.custom_fields`.
   *
   * Sem `.default()` de propósito: gravar `negocio` em cima de um funil que não
   * tem a chave faria toda definição existente mudar de forma ao salvar (o
   * `handleSave` regrava `fields` inteiro). A ausência é LIDA como `negocio` em
   * `lib/leads/campos-do-funil.ts`, e a tela só escreve a chave quando é
   * `contato`.
   */
  escopo: z.enum(["negocio", "contato"]).optional(),
  /**
   * QUANDO este campo passa a OBRIGAR (issue #1536).
   *
   * `required` continua com o significado antigo (destaca o campo no formulário);
   * quem barra um movimento de etapa ou um encerramento é SÓ isto aqui — um funil
   * sem `obrigatorio_em` se comporta exatamente como se comportava antes.
   *
   * - `etapas`: etapas do funil nas quais entrar já exige o valor preenchido;
   * - `ao_ganhar`: exigido quando a escrita fecha o negócio como ganho;
   * - `ao_perder`: exigido quando a escrita o deixa perdido.
   *
   * A decisão é do servidor (`lib/leads/campos-exigidos.ts`), não do schema: o
   * schema só diz o que PODE ser exigido, e uma lista vazia significa "nunca".
   */
  obrigatorio_em: z
    .object({
      etapas: z.array(z.string().uuid()).max(50).optional(),
      ao_ganhar: z.boolean().optional(),
      ao_perder: z.boolean().optional(),
    })
    .optional(),
  options: z
    .array(
      z.object({
        value: z.string().min(1),
        label: z.string().min(1),
        /**
         * APELIDOS da opção (issue #2521): outras grafias que devem casar com
         * ela. `Nova York` ← `New York`, `NY`, `NYC`. Alimentam a busca e a
         * normalização do `searchable_select` (iguais a `value`/`label`, sem
         * caixa, acento nem espaço a mais). Opcional e ausente por padrão — a
         * lista de quem só digitou valores continua idêntica à de antes.
         */
        aliases: z.array(z.string().min(1).max(80)).max(20).optional(),
      }),
    )
    .optional(),
  /**
   * QUANDO este campo aparece (issue #2728) — "mostrar só quando outro tem
   * determinado valor".
   *
   * A condição é montada no editor de campos do funil (campo + operador +
   * valor) e lida por `lib/schemas/mostrar-quando.ts`, que os quatro pontos de
   * renderização consultam. Esconder NÃO apaga valor: quem filtra é a lista
   * que a tela renderiza, e o `custom_fields` gravado segue intacto.
   *
   * Ausente é o caminho de todo funil instalado hoje — a régua continua
   * opt-in, igual a `obrigatorio_em`.
   */
  mostrar_quando: mostrarQuandoSchema.optional(),
  /**
   * O FORMATO que o valor tem de ter (issue #2730): regex em string, na grafia
   * do `pipeline.settings.fields` — `"^\\d{1,2}(,\\d{1,2})*$"` por exemplo.
   *
   * Opcional e SEM refinamento aqui de propósito. `camposDoFunil` lê esta
   * definição com `safeParse` e DESCARTE o campo que não passa: se este schema
   * passasse a exigir regex compilável, um `padrao` quebrado apagaria o campo
   * inteiro da tela em vez de bloquear a gravação dele. A régua em si é em
   * `lib/leads/padrao-do-campo` — fecha a porta com frase legível e nunca
   * lança — e é lá que a regex inválida vira `padrao_invalido`.
   *
   * `mensagem_padrao` é a frase que o DONO escreveu para quem digitar fora do
   * formato ("Use só números separados por vírgula, ex.: 2,9"). É dado, não
   * interface: aparece como está, em qualquer idioma, porque traduzi-la seria
   * trocar a instrução que o próprio operador deu.
   */
  padrao: z.string().optional(),
  mensagem_padrao: z.string().optional(),
  /**
   * PERMITIR VALOR NOVO (issue #2521) — só faz sentido no `searchable_select`.
   *
   * LIGADO, a pessoa pode cadastrar na ficha um valor que não está na lista e
   * ele é gravado como digitado. DESLIGADO (o padrão, e a chave ausente em toda
   * definição que já existe), a escrita só aceita um valor que case com uma
   * opção (por `value`, `label` ou apelido), gravando o `value` CANÔNICO.
   * A régua vale na ficha (CustomFieldsEditor) e, desde #3508, nas escritas do
   * servidor (`lib/leads/opcao-do-campo-no-servidor.ts`).
   */
  allow_new: z.boolean().optional(),
  /**
   * MÚLTIPLA ESCOLHA (issue #3182) — só faz sentido no `searchable_select`.
   *
   * LIGADO, o campo grava uma LISTA de valores canônicos em vez de um só: numa
   * venda "forfait" o mesmo negócio tem vários fornecedores (aéreo pela
   * consolidadora A, hotel pela operadora B), dois hotéis, duas companhias — e
   * com um valor só o relatório "quanto vendemos com cada fornecedor" sai
   * incompleto. A busca com apelidos e a canonicalização continuam as mesmas,
   * por item (`lib/leads/campos-pesquisaveis`).
   *
   * DESLIGADO (o padrão, e a chave ausente em toda definição que já existe), o
   * campo segue de valor único, byte a byte: nada do que está gravado hoje muda
   * de forma. É a chave `multiple: true` do item 1 da issue, escolhida em vez de
   * um tipo novo no enum — o tipo `searchable_select` já é o que a tela, o
   * schema e a API conhecem, e o modo é uma propriedade dele.
   */
  multiple: z.boolean().optional(),
  /**
   * MOSTRAR NO RESUMO DA PASSAGEM (issue #4303).
   *
   * LIGADO, o valor que este campo tem no CARD entra no resumo que a pessoa lê
   * ao assumir a conversa (`montarBriefingDaPassagem`, bloco "Dados coletados
   * automaticamente"), com o RÓTULO do campo. É o dado que decide a próxima
   * frase de quem atende — consumo em kWh, valor da conta — e que hoje só
   * aparece se a pessoa abrir o card.
   *
   * DESLIGADO (o padrão) é o que toda definição já instalada é: a chave ausente
   * não liga nada, e o resumo sai byte a byte como saía antes desta opção. Não
   * há migration porque a definição é o jsonb `pipelines.settings.fields`; um
   * funil antigo simplesmente não tem a chave.
   *
   * A leitura é `lib/leads/campos-do-resumo-da-passagem.ts`; quem lê só o CARD
   * da conversa (negócio), nunca campos do contato nem de outra organização.
   */
  mostrar_no_resumo_da_passagem: z.boolean().optional(),
  /**
   * A IA PODE LER ESTE CAMPO? (issue #4669)
   *
   * LIGADO, o valor deste campo pode chegar ao modelo: o bloco do negócio do
   * follow-up escrito por IA (`lib/agent-engine/agent/negocio-do-followup.ts`)
   * e a leitura `crm_get_lead` DENTRO de um turno de agente
   * (`lib/mcp/tools/leads.ts`) o devolvem. DESLIGADO, o valor fica no card e
   * não vai para o modelo por nenhum destes dois caminhos — documento, dado de
   * saúde, observação interna.
   *
   * A AUSÊNCIA é DESMARCADO, e isso é a decisão desta fatia, não um detalhe:
   * um campo que ninguém marcou NÃO está autorizado a ir para o modelo.
   * `null` numa caixa de consentimento não é `sim` — e é o que o dono do funil
   * espera ao ver a caixa vazia. Consequência declarada: as definições que já
   * existem (sem a chave) param de ir ao modelo até alguém marcá-las; é o
   * mesmo sentido dos outros booleanos opcionais daqui (`multiple`,
   * `allow_new`, `mostrar_no_resumo_da_passagem`), cuja ausência também é
   * "desligado". O interruptor mora na mesma fatia, na tela do funil
   * (`app/app/settings/tenant/pipelines/_client.tsx`), e desmarcá-lo APAGA a
   * chave — é o que faz da ausência o desmarcado também no que a tela grava.
   *
   * Sem `.default(false)` de propósito, igual a `escopo`: o `handleSave`
   * regrava `fields` inteiro, e gravar a chave em cima de toda definição
   * existente mudaria a forma do funil no primeiro salvamento. Quem lê só o
   * `true` explícito — `campoLiberadoParaIa` em `lib/leads/campos-do-funil.ts` —
   * é a régua única dos dois caminhos.
   */
  ia_pode_ler: z.boolean().optional(),
  /**
   * "A IA PREENCHE ESTE CAMPO" (issue #5317) — a marca que autoriza o assistente
   * a GRAVAR neste campo do negócio a partir da conversa.
   *
   * Sem `.default(false)`, pela mesma razão de `ia_pode_ler`: a tela regrava
   * `fields` inteiro e gravar a chave em toda definição existente mudaria a
   * forma do funil no primeiro salvamento. Quem lê só o `true` EXPLÍCITO —
   * `campoPreenchivelPelaIa` em `lib/leads/campos-do-funil.ts`.
   *
   * A marca é mais forte que `ia_pode_ler` e o liga junto (o modelo precisa ver
   * o que já existe para não sobrescrever): `campoLiberadoParaIa` aceita as
   * duas. Desligar `ia_pode_ler` continua desligando as duas — a leitura é
   * pré-requisito da escrita.
   */
  ia_preenche: z.boolean().optional(),
  /**
   * "QUANDO E COMO PREENCHER" (issue #5317) — a orientação do dono do funil para
   * o campo marcado com `ia_preenche`. Vai ao modelo junto da chave; sem ela o
   * modelo deduz a regra do rótulo, que é o que a issue mediu falhando.
   */
  ia_preenche_quando: z.string().max(500).optional(),
});
export type CustomFieldDef = z.infer<typeof customFieldSchema>;

/**
 * Aplica a caixa "A IA pode ler este campo" (#4669 / #5317).
 *
 * Desmarcar apaga também `ia_preenche` e `ia_preenche_quando`: a leitura é
 * pré-requisito da escrita, e deixar a marca de preenchimento para trás faria
 * `campoLiberadoParaIa` continuar liberando o valor ao modelo com a tela
 * dizendo "Desligado, o valor fica só no card" (#5456, item 2).
 */
export function aplicarIaPodeLer(
  campo: CustomFieldDef,
  ligado: boolean,
): CustomFieldDef {
  if (ligado) return { ...campo, ia_pode_ler: true };
  const semLeitura = { ...campo };
  delete semLeitura.ia_pode_ler;
  delete semLeitura.ia_preenche;
  delete semLeitura.ia_preenche_quando;
  return semLeitura;
}

/**
 * A COTA DE CAMPOS DO NEGÓCIO por funil (issues #3111 e #4780).
 *
 * O teto de 50 nasceu quando TODO campo do funil era do NEGÓCIO. Desde a #2791
 * os campos do CONTATO também são declarados no funil padrão (`escopo:
 * "contato"`) e passaram a DISPUTAR a mesma cota: a instalação do autor, com 20
 * campos do negócio + 20 do contato, chegava a 40 de 50 e travava antes de
 * cobrir o negócio.
 *
 * A cota vale SÓ para o NEGÓCIO. O campo do contato não aparece no card e o
 * valor dele mora em `contacts.custom_fields`, não em `crm_leads.custom_fields`
 * — não é um campo do funil na conta que importa. Não há cota própria do
 * contato: nada no produto limita quantos campos uma ficha de contato pode
 * declarar.
 *
 * O NÚMERO subiu de 50 para 100 na #4780: uma agência de viagens precisava de
 * +5 campos condicionais no funil e batia no teto. É a saída 1 da issue
 * ("aumentar o limite, ex.: 100"), a única que esta entrega faz — contar
 * condicionais à parte e agrupar por produto (saídas 2 e 3) são decisão de
 * produto do mantenedor. A régua de CONTAGEM não mudou com isso.
 *
 * A régua do NEGÓCIO NÃO afrouxou além do número: a ausência de `escopo` lê
 * como `negocio` (mesma leitura de `lib/leads/campos-do-funil.ts`), então toda
 * definição que já existe continua contando e 101 campos do negócio seguem
 * recusados.
 */
export const MAX_CAMPOS_DO_NEGOCIO = 100;

/** A recusa do teto, legível: diz o número e o que não entra na conta. */
export const MENSAGEM_DO_TETO_DE_CAMPOS_DO_NEGOCIO = `O funil aceita no máximo ${MAX_CAMPOS_DO_NEGOCIO} campos do negócio. Os campos do contato não entram nesta conta.`;

/**
 * A recusa da chave repetida (#4043), legível — e com a chave dentro.
 *
 * A ordem do funil É a do array, e `crm_leads.custom_fields` é um objeto lido
 * POR CHAVE: dois campos com a mesma chave disputam a mesma posição na tela e a
 * mesma gaveta do negócio. Enquanto só existia adicionar/remover, isso passava
 * calado; com reordenar, "qual dos dois vem primeiro" deixa de ter resposta.
 */
export const MENSAGEM_DE_CHAVE_REPETIDA = (chave: string) =>
  `A chave "${chave}" aparece mais de uma vez nos campos deste funil. Cada campo precisa de uma chave própria.`;

/**
 * `fields` do PATCH: a cota conta só os campos do NEGÓCIO.
 *
 * O array segue sendo `customFieldSchema[]` (a forma de cada campo não mudou) —
 * o que mudou é O QUE a cota conta. Quem escreve a mensagem é esta régua, para
 * a tela do funil e a captação dizerem a mesma frase.
 *
 * A CHAVE REPETIDA (#4043) é recusada aqui, e não campo a campo: `customFieldSchema`
 * julga um item, e o defeito só existe na lista. Repetir a chave não é "ordem
 * estranha" — é a lista deixando de descrever uma ordem possível.
 */
export const camposDoFunilPatchSchema = z
  .array(customFieldSchema)
  .superRefine((campos, ctx) => {
    const doNegocio = campos.filter((campo) => campo.escopo !== "contato").length;
    if (doNegocio > MAX_CAMPOS_DO_NEGOCIO) {
      ctx.addIssue({
        code: "custom",
        message: `${MENSAGEM_DO_TETO_DE_CAMPOS_DO_NEGOCIO} Recebidos ${doNegocio}.`,
      });
    }
    // Uma issue só: cinco repetições da mesma chave não são cinco consertos.
    const vistas = new Set<string>();
    for (const campo of campos) {
      if (vistas.has(campo.key)) {
        ctx.addIssue({ code: "custom", message: MENSAGEM_DE_CHAVE_REPETIDA(campo.key) });
        return;
      }
      vistas.add(campo.key);
    }
  });

/** Os campos que a retomada de negócio encerrado pode copiar (issue #1538). */
export const CAMPOS_COPIAVEIS_NA_RETOMADA = [
  "custom_fields",
  "tags",
  "description",
  "value_cents",
  "currency",
  "expected_close_date",
  "owner_user_id",
  "owner_agent_id",
] as const;

export const pipelineConfigPatchSchema = z.object({
  vocabulary: z
    .object({
      lead: z.string().min(1).max(40).optional(),
      deal: z.string().min(1).max(40).optional(),
      won: z.string().min(1).max(40).optional(),
      lost: z.string().min(1).max(40).optional(),
    })
    .optional(),
  fields: camposDoFunilPatchSchema.optional(),
  /**
   * Os motivos de perda do funil (issue #1537): texto puro continua valendo —
   * nenhum funil existente precisa migrar dado — e quem quiser agrupar no
   * relatório "Perdas" grava `{ label, categoria }`. O rótulo é o mesmo de
   * antes (mesmo teto de 80 caracteres); a categoria é opcional e cabe em 40.
   *
   * O trigger `fn_validate_lost_reason_required` lê o `label` dos objetos e o
   * texto dos strings — a mesma régua, dois formatos. Gravar só o texto e
   * filtrar depois por prefixo faria o filtro virar busca, que é a alternativa
   * que a issue descarta.
   */
  lost_reasons: z
    .array(
      z.union([
        z.string().min(1).max(80),
        z.object({
          label: z.string().min(1).max(80),
          categoria: z.string().min(1).max(40).optional(),
        }),
      ]),
    )
    .max(50)
    .optional(),
  /**
   * AS CATEGORIAS DE PERDA DESTE FUNIL (#4437).
   *
   * A lista de fábrica (`CATEGORIAS_DE_PERDA`) é o piso de quem nunca declarou
   * nada — mas ela é do PRODUTO, não do negócio: uma clínica não perde por
   * "Concorrência" e uma loja precisa de "Risco". Aqui o funil declara as suas,
   * na ordem em que quer vê-las na tela.
   *
   * DOUTRINA DA CHAVE (a mesma de `ocultar_encerrados_dias`):
   *   - AUSENTE = o funil nunca declarou → vale a lista de fábrica, MAIS as
   *     categorias que os motivos já usam (é assim que o "Risco" gravado à mão
   *     no "Possível fraude" continua existindo sem migração de dado);
   *   - PRESENTE, inclusive `[]` = decisão da organização → vale exatamente o
   *     que está aqui. `[]` é legítimo: esconder todas é uma escolha, e não
   *     pode ressuscitar a lista de fábrica.
   *
   * Esconder uma categoria é TIRÁ-LA DAQUI, e só isso: o `categoria` gravado em
   * `lost_reasons` não é tocado, então o motivo que já usava continua agrupado
   * no relatório e continua mostrando a categoria dele no menu. O que muda é
   * que ela deixa de ser oferecida para os OUTROS motivos.
   *
   * Renomear é trocar o texto na lista; a tela reescreve o `categoria` dos
   * motivos que usavam o nome antigo, senão o vínculo viraria um rótulo órfão.
   */
  lost_reason_categories: z
    .array(z.string().min(1).max(MAX_CARACTERES_DA_CATEGORIA_DE_PERDA))
    .max(MAX_CATEGORIAS_DE_PERDA)
    .optional(),
  /**
   * O MOTIVO DE GANHO por funil (issue #1536) — espelho de `lost_reasons`.
   * Sem lista cadastrada o motivo é texto livre; com lista, só o que está nela
   * passa (`recusaDeMotivoDoGanho`, o equivalente do ganho à CHECK que o banco
   * já tem para a perda — para o ganho não há trigger, então quem aplica é aqui).
   */
  won_reasons: z.array(z.string().min(1).max(80)).max(50).optional(),
  /** Obrigatóriedade do motivo de ganho, opt-in por funil (padrão: não exigir). */
  won_reason_required: z.boolean().optional(),
  /**
   * A comanda do ganho, opt-in por funil (CR do PR #2220, #1477). Ausente ou
   * `false` é DESLIGADO — o padrão que a doutrina de extensões exige ("se
   * nenhuma organização ativar isto, a operação comum continua inteira?"): em
   * loja com checkout, infoproduto ou imobiliária o valor do negócio não é
   * conta a receber. Quem lê é o consumidor de `lead.won`
   * (`lib/financeiro/comanda-do-ganho.handler.ts`), não esta tela.
   */
  comanda_no_ganho: z.boolean().optional(),
  /**
   * O que acontece quando um negócio ENCERRADO volta (issue #1538). Ausente é
   * `mesmo_registro`, o comportamento de antes: reabre o mesmo negócio. Com
   * `novo_negocio`, mover o encerrado para etapa aberta é recusado e a saída é
   * a retomada (`lib/leads/reabertura.ts`).
   */
  reabertura: z.enum(["mesmo_registro", "novo_negocio"]).optional(),
  /** O que a retomada copia da origem; ausente é o piso (`custom_fields` e tags). */
  reabertura_campos: z.array(z.enum(CAMPOS_COPIAVEIS_NA_RETOMADA)).max(8).optional(),
  /**
   * A ENTRADA DO INBOX — em que ETAPA deste funil a conversa nova vira card
   * (issue #3011, fatia 1).
   *
   * Hoje a etapa de entrada não é escolhida por ninguém: é a de menor
   * `position` entre as não-arquivadas (`lib/leads/nascimento-do-lead.ts`). Quem
   * opera com uma etapa "Conversas iniciadas" não tinha como dizer isso ao
   * produto — a conversa nascia na primeira etapa que já existia, e a separação
   * entre "chegou" e "está sendo atendido" ficava por conta de arrasto manual.
   *
   * ⚠️ O QUE ESTE BLOCO **NÃO** ESCOLHE: o FUNIL. O card continua nascendo no
   * funil de entrada (`crm_pipelines.is_default`), e só a ETAPA é declarada
   * aqui. Escolher o funil dentro do `settings` de um funil seria a roda
   * quadrada — o valor apontaria para outra linha da mesma tabela e nenhum
   * CHECK poderia cobrar que ela exista, seja do mesmo tenant ou não.
   *
   * ⚠️ A CHAVE É `ativa`. Como em `settings.crm.cliente_pela_agenda`, só o
   * `true` EXPLÍCITO liga; ausente, `false` ou qualquer outro valor é o
   * comportamento de sempre (a primeira etapa). Quem lê confere o `stage_id`
   * de novo contra o banco — `z.uuid()` aqui diz que o valor tem forma de
   * identificador, não que a etapa exista, esteja neste funil ou esteja aberta:
   * a régua final é a consulta, e é ela que impede um card nascer em etapa de
   * outro tenant ou em "Perdido".
   *
   * `stage_id` é opcional para a tela poder DESLIGAR sem perder a etapa
   * escolhida — religar não deve obrigar a escolher de novo.
   */
  entrada_do_inbox: z
    .object({
      ativa: z.boolean(),
      stage_id: z.uuid().nullable().optional(),
    })
    .optional(),
  /**
   * O RECORTE DE ENCERRADOS ANTIGOS do quadro (#2995) — a opção POR FUNIL que
   * deixa fora da tela os negócios encerrados há mais de N dias. Ausente ou `0`
   * é DESLIGADO: o quadro continua trazendo tudo, como sempre trouxe.
   *
   * `0` E NÃO `null` PARA O "DESLIGUEI", e essa é a parte que importa: a action
   * faz merge com o settings que está no banco gravando só as chaves que vêm no
   * patch, então um `undefined` deixaria o valor antigo na linha — a pessoa
   * desligaria a opção, salvaria, e os cards continuariam sumindo. O teto
   * (`DIAS_MAXIMO_DO_RECORTE`, dez anos) vem do domínio
   * (`lib/kanban/recorte-de-encerrados`), que é quem decide o que é um recorte
   * válido: um número escrito aqui e outro lá divergiriam no primeiro ajuste.
   */
  ocultar_encerrados_dias: z.number().int().min(0).max(DIAS_MAXIMO_DO_RECORTE).optional(),
  /**
   * A JANELA DO NEGÓCIO PERDIDO QUE VOLTA (#4076): quantos dias depois da
   * perda a mensagem do contato ainda REABRE o mesmo card em vez de abrir um
   * negócio novo. `0` (e a chave ausente, que é o estado de todo funil de hoje)
   * é DESLIGADO — o comportamento de antes da opção existir.
   *
   * O teto vem do domínio (`lib/leads/janela-do-perdido`), que é quem decide o
   * que é uma janela válida: um número escrito aqui e outro lá divergiriam no
   * primeiro ajuste, e a tela mostraria um valor que o motor ignora. `min(0)` e
   * não `min(1)`: o zero é uma DECISÃO (desliguei), e recusá-lo deixaria a
   * janela antiga gravada quando alguém desmarcasse a opção.
   */
  reabrir_perdido_dias: z.number().int().min(0).max(DIAS_MAXIMO_PARA_REABRIR).optional(),
  /**
   * O CLIENTE QUE VOLTA (A16): quando um negócio nasce por RETOMADA neste funil
   * (`source = 'retomada'`), a conversa do contato, calada desde uma passagem
   * para humano, volta ao automático e o agente da etapa assume. Desligado (a
   * chave ausente, que é todo funil de hoje) nada muda. Bloco e não booleano solto
   * para a tela e a leitura (`devolverConversaNaRetomada`) terem onde somar
   * outras decisões da retomada sem mexer no formato.
   */
  retomada: z.object({ devolver_conversa: z.boolean() }).strict().optional(),
  /**
   * OS ATALHOS DO CARD (issue #3487) — os botões que abrem outro sistema com o
   * dado do cliente: `tel:` para o softphone do PABX, `https://…?cliente={{erp_id}}`
   * para o app de pedidos.
   *
   * ─── A régua do ESQUEMA, e por que ela está aqui ──────────────────────────
   *
   * O `url` é digitado por uma pessoa e renderizado para outras: o valor vira
   * `<a href>`, e `javascript:`/`data:` num href é execução de código a um
   * clique. A allowlist (`tel:`, `http:`, `https:`) RECUSA NA GRAVAÇÃO, e a
   * renderização revalida o que veio do banco (`lib/leads/atalhos-do-card.ts`,
   * `atalhosParaExibir`) — o `settings` é jsonb, escrito também por script, seed
   * e restauração de backup, e um valor posto por fora passaria por esta porta
   * sem tocá-la.
   *
   * ⚠️ `refine` e não `z.enum`: a mensagem de erro precisa dizer QUAL regra
   * caiu, e o formulário lê o `details` para marcar a linha errada.
   *
   * `atalhos` AUSENTE é o estado de todo funil instalado: nenhum botão, e o card
   * continua idêntico ao de antes desta entrega.
   */
  atalhos: z
    .array(
      z.object({
        rotulo: z.string().trim().min(1).max(TAMANHO_MAXIMO_DO_ROTULO),
        icone: z.enum(ICONES_DE_ATALHO),
        url: z
          .string()
          .trim()
          .min(1)
          .max(TAMANHO_MAXIMO_DO_MODELO)
          .refine(modeloAceito, { message: "esquema_nao_permitido" }),
        /**
         * A forma do telefone no `tel:` (2ª fatia da #3487). Opcional: ausente é
         * `completo`, o E.164 de sempre — todo atalho gravado antes desta opção
         * continua idêntico, e o patch antigo (sem a chave) continua válido.
         * `z.enum` aqui e não `refine`: é vocabulário fechado de duas palavras,
         * e a mensagem de erro não precisa ensinar nada além da lista.
         */
        discagem: z.enum(MODOS_DE_DISCAGEM).optional(),
      }),
    )
    .max(MAX_ATALHOS)
    .optional(),
});
export type PipelineConfigPatch = z.infer<typeof pipelineConfigPatchSchema>;

/**
 * A marca da INSTALAÇÃO (`platform_branding`) — o que a server action aceita.
 *
 * `.nullable()` em cada campo, e não `.optional()`: aqui `null` é um valor com
 * significado ("apague este campo, quero o padrão do produto"), e ausência
 * significaria "não mexa". Colapsar os dois faria a tela não ter como limpar o
 * logo depois de configurá-lo.
 *
 * `accent_hex` valida com `ehHexValido` — o validador do domínio, o MESMO que
 * `lib/branding/schema.ts` usa — e a action normaliza antes de gravar. Um regex
 * novo escrito aqui divergiria do CHECK do banco (`^#[0-9a-f]{6}$`) e o operador
 * receberia um `23514` cru na tela em vez de "essa cor não é válida".
 */
export const platformBrandingSchema = z.object({
  app_name: z.string().trim().min(1).max(120).nullable(),
  logo_url: z.string().trim().url().max(2048).nullable(),
  accent_hex: z
    .string()
    .trim()
    .refine(ehHexValido, { message: "Use uma cor no formato #rrggbb" })
    .nullable(),
  /**
   * A cor da marca NO TEMA ESCURO (#2482) — o par de `accent_hex`, do mesmo
   * jeito que a tela já tem o par de logo.
   *
   * `.nullable()` como os irmãos: `null` é "apague", e os dois temas voltam a
   * derivar da cor principal. A retrocompatibilidade que a issue pede não mora
   * aqui — ela mora no BANCO (`accent_dark_hex` pode ser `null` em toda linha
   * gravada antes da coluna) e no envelope (`corEscura` some do objeto
   * resolvido), que são os dois lados que código antigo lê.
   */
  accent_dark_hex: z
    .string()
    .trim()
    .refine(ehHexValido, { message: "Use uma cor no formato #rrggbb" })
    .nullable(),
  show_powered_by: z.boolean(),
});
export type PlatformBrandingInput = z.infer<typeof platformBrandingSchema>;

/**
 * A marca da ORGANIZAÇÃO (`organizations.settings.branding`) — o cliente final
 * do revendedor, e o que a Server Action `updateMarcaDaOrganizacao` aceita.
 *
 * `.nullable()` pelo mesmo motivo do schema de cima: aqui `null` é um valor com
 * significado ("apague este campo, quero o que vem da instalação") e ausência
 * significaria "não mexa". Colapsar os dois deixaria o admin sem como voltar
 * atrás depois de escolher uma cor.
 *
 * SEM `logo_url`: upload é a fase seguinte (bucket, policies, limite de tamanho,
 * delete-on-replace). Um campo aqui hoje seria contrato oferecido e não
 * implementado — a precedência por campo garante que o logo da instalação
 * continua valendo enquanto isso.
 *
 * `accent_hex` valida com `ehHexValido` — o MESMO validador do domínio que
 * `lib/branding/schema.ts` usa — e a action normaliza antes de gravar. Um regex
 * novo escrito aqui divergiria da regex da função SQL (`^#[0-9a-f]{6}$`) e o
 * admin receberia um `22023` cru na tela em vez de "essa cor não é válida".
 */
export const marcaDaOrganizacaoSchema = z.object({
  app_name: z.string().trim().min(1).max(120).nullable(),
  accent_hex: z
    .string()
    .trim()
    .refine(ehHexValido, { message: "Use uma cor no formato #rrggbb" })
    .nullable(),
  /** A cor do TEMA ESCURO (#2482) — o par de `accent_hex`, mesma validação. */
  accent_dark_hex: z
    .string()
    .trim()
    .refine(ehHexValido, { message: "Use uma cor no formato #rrggbb" })
    .nullable(),
  /**
   * O remetente do e-mail de AUTOMAÇÃO da organização (#3287, fatia 1) — o nome
   * de exibição e o "responder para".
   *
   * `email_from_name` é texto livre (limite de 120, o mesmo do nome da empresa:
   * cabeçalho `From:` longo é o que os clientes de e-mail cortam). Vazio vira
   * `null` na tela, e `null` é "use o da plataforma".
   */
  email_from_name: z.string().trim().max(120).nullable(),
  /**
   * `email_reply_to` valida com o MESMO piso de "cara de endereço" do disparo
   * (`lib/email/remetente-da-organizacao.ts`): recusar aqui é o conserto que a
   * pessoa vê na tela, em vez de um `Reply-To:` torto que o provedor devolveria
   * como erro opaco no meio de um envio real.
   */
  email_reply_to: z
    .string()
    .trim()
    .max(254)
    .refine((valor) => valor === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valor), {
      message: "Use um endereço de e-mail como contato@suaempresa.com",
    })
    .nullable(),
});
export type MarcaDaOrganizacaoInput = z.infer<typeof marcaDaOrganizacaoSchema>;

/**
 * A CONTA Resend da organização (#3287, fatia da conta própria) — o que a
 * server action `conectarContaResendDaOrganizacao` aceita.
 *
 * `api_key` é a chave CRUA que a pessoa colou do painel da Resend. Ela NUNCA é
 * gravada em claro nem devolvida: a action cifra antes de gravar
 * (`organization_resend_accounts`) e a tela só vê os 4 últimos. O `.min(10)` é
 * o mesmo piso do `criarCliente` da Resend — uma chave mais curta não é chave.
 *
 * `from_email` é o endereço de remetente no DOMÍNIO da organização. A forma é
 * validada aqui; o domínio ser VERIFICADO na conta é conferido pela API da
 * Resend na própria action (`verificarDominioNaResend`) — o critério (E): a
 * recusa de domínio não verificado é mensagem própria, não erro cru da API.
 */
export const contaResendDaOrganizacaoSchema = z.object({
  api_key: z.string().trim().min(10, "Cole a chave da sua conta Resend.").max(200),
  from_email: z
    .string()
    .trim()
    .max(254)
    .refine((valor) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(valor), {
      message: "Use um endereço de e-mail como contato@suaempresa.com",
    }),
});
export type ContaResendDaOrganizacaoInput = z.infer<typeof contaResendDaOrganizacaoSchema>;

export const MIN_AGENDA_PENDING_EXPIRY_MINUTES = 15;

/** Prazos por organização. Leitura legada degrada; escrita usa schema estrito. */
export const agendaSettingsWriteSchema = z.strictObject({
  confirmation_delay_minutes: z.number().int().min(1).max(10080),
  unknown_protection_minutes: z.number().int().min(1).max(10080),
  /**
   * Quanto tempo um pedido não confirmado segura o horário.
   *
   * ⚠️ `.default()` e não obrigatório: este schema é `strictObject`, e torná-lo
   * exigido faria TODO PATCH já escrito (que manda só os dois campos de cima)
   * passar a falhar — o tipo de mudança que a doutrina de packaging proíbe,
   * porque quebra quem já instalou sem nenhum aviso.
   *
   * 24h é o default porque quem confere a fila uma vez por dia não pode perder
   * pedido. O mínimo é 15 minutos: abaixo disso a expiração corre com quem está
   * decidindo naquele instante.
   */
  pending_expires_after_minutes: z.number().int().min(MIN_AGENDA_PENDING_EXPIRY_MINUTES).max(10080).default(1440),
}).refine(v => v.unknown_protection_minutes >= v.confirmation_delay_minutes, {message:"O prazo de proteção deve ser maior que o prazo de confirmação."});
export const agendaSettingsSchema = agendaSettingsWriteSchema.catch({confirmation_delay_minutes:10,unknown_protection_minutes:1440,pending_expires_after_minutes:1440});

/**
 * `organizations.settings.crm` — regras de CRM que cada organização liga para si.
 *
 * `cliente_pela_agenda`: quem tem horário marcado vira cliente (migration 0262).
 * Nasce DESLIGADA em toda organização, e só um administrador a liga, por
 * `fn_definir_cliente_pela_agenda` (nunca por UPDATE em `organizations`).
 *
 * ⚠️ SÓ O BOOLEANO `true` LIGA — e é a mesma régua do banco, que compara
 * `settings->'crm'->'cliente_pela_agenda' = 'true'::jsonb` em
 * `fn_marcar_contato_como_cliente`. Ausente, `false`, a string `"true"` ou
 * qualquer lixo é desligado aqui E lá. Se os dois idiomas divergissem, a tela
 * mostraria o selo de uma regra que o trigger não aplica.
 *
 * `cliente_pela_venda` e `pos_venda_dias` (#3644): quem já COMPROU volta pelo
 * funil de clientes, e não pelo de captação — e, dentro da janela de pós-venda,
 * a conversa não vira card nenhum. As duas nascem desligadas; a régua de leitura
 * é a mesma da chave acima.
 *
 * `internal_contact_tags` (#2353): a lista de etiquetas que marcam um contato
 * INTERNO (equipe, sócio, família, fornecedor). Contato com uma delas não vira
 * card e não recebe atendimento da IA — ver `lib/contacts/tags-internas.ts`.
 * Mora no MESMO bolso jsonb porque já existia para a chave acima: nenhuma
 * coluna nem tabela nova, e o par (liga/desliga + lista) fica no lugar em que a
 * organização já procura as regras de CRM. Ausente/lixo → lista vazia (nenhum
 * contato é interno), que é o comportamento de antes desta chave existir.
 */
export const internalContactTagsSchema = z.array(z.string()).catch([]);

/**
 * `team_contact_tags` (#3534): a lista de etiquetas que marcam um contato da
 * EQUIPE QUE CONTINUA SENDO ATENDIDA — sócio que testa o agente, pessoa que
 * pede informação a qualquer hora. A diferença para `internal_contact_tags` é
 * toda a razão de a chave existir:
 *
 *   - `internal_contact_tags` → o contato NÃO é atendido pela IA (veto
 *     `contato_interno`) e não vira card;
 *   - `team_contact_tags`     → o contato É atendido (o turno segue normal),
 *     é medido e registrado, mas nenhum repasse AUTOMÁTICO o silencia.
 *
 * Mesma forma de leitura (`catch([])`), mesmo bolso jsonb, nenhuma migration:
 * quem nunca configurar a lista mantém exatamente o comportamento de antes.
 */
export const teamContactTagsSchema = z.array(z.string()).catch([]);

export const crmSettingsSchema = z
  .object({
    cliente_pela_agenda: z.boolean().catch(false),
    internal_contact_tags: internalContactTagsSchema,
    team_contact_tags: teamContactTagsSchema,
    /**
     * `telefone_de_ficha_vazia` (issue #2593): o telefone que o cliente diz
     * numa conversa entra SOZINHO na ficha SEM número — sem passar pela fila de
     * proposta que a spec 17 §4b exige para o resto do dado ouvido.
     *
     * ⚠️ NASCE DESLIGADA em toda organização, e é o oposto do `cliente_pela_agenda`
     * só na régua de leitura: lá "ausente = desligado", aqui TAMBÉM (só o booleano
     * `true` liga). Não é assimetria acidental — a spec 17 §4b diz que o dado
     * ouvido é PROPOSTO, não gravado, e a exceção só existe onde quem instala
     * decide abrir mão dessa garantia. Um jsonb ausente tem de continuar sendo o
     * comportamento de sempre.
     *
     * Não mora no `settings.agenda` porque aquele objeto é SUBSTITUÍDO inteiro
     * pelo `fn_agenda_settings` (ver `colegasPodemMexerNaAgendaLigado`); `crm` é
     * o bloco que as regras de contato já usam.
     */
    telefone_de_ficha_vazia: z.boolean().catch(false),
    nome_informado_no_atendimento: z.boolean().catch(false),
    /**
     * `avisar_transferencia_no_whatsapp` (#3784): a transferência para atendimento
     * humano também manda o aviso ao número do Aviso no WhatsApp.
     *
     * ⚠️ NASCE LIGADA, ao contrário das vizinhas: é a régua do aviso de
     * Propostas (`proposals.avisar_no_whatsapp !== false`), e não a das regras
     * de contato. Ela não grava dado de ninguém; só existe para quem já ligou o
     * Aviso de caso poder tirar as transferências do teto diário do número.
     * Só o booleano `false` desliga — e é a mesma régua do SQL do handoff
     * (`is distinct from 'false'::jsonb`), que decide se o evento nem nasce.
     */
    avisar_transferencia_no_whatsapp: z.boolean().catch(true),
    /**
     * `aviso_transferencia_com_nome`: o aviso de transferência também leva o
     * PRIMEIRO nome do cliente, além do link.
     *
     * ⚠️ NASCE DESLIGADA, ao contrário da vizinha `avisar_transferencia_no_whatsapp`:
     * a mensagem padrão é mínima por decisão de privacidade. Só o booleano `true` liga.
     *
     * Só o nome, nunca o "resumo" (doc 372 = A, que segue o doc 176): texto escrito
     * pela IA chega à equipe com a cara da empresa, e na maioria das passagens o
     * `last_handoff_reason` nem é resumo — é código interno (`requested_human`).
     */
    aviso_transferencia_com_nome: z.boolean().catch(false),
    /**
     * `cliente_pela_venda` (#3644): quem JÁ COMPROU (tem negócio `won` e nenhum
     * aberto) volta pelo funil de clientes, e não pelo de captação.
     *
     * ⚠️ NASCE DESLIGADA em toda organização, e a régua é a mesma das outras
     * duas chaves: só o booleano `true` liga. Desligada, o roteamento é
     * exatamente o de antes desta chave existir (`first_service_at` com a regra
     * da agenda ligada) — é o que permite entregar a regra sem tocar em quem não
     * a pediu.
     *
     * Mora no `crm` porque é uma regra de CONTATO, como as vizinhas — nenhuma
     * coluna nem tabela nova, como o mantenedor decidiu no #2593.
     */
    cliente_pela_venda: z.boolean().catch(false),
    /**
     * `pos_venda_dias` (#3644): a janela em que a conversa de quem acabou de
     * comprar NÃO abre negócio nenhum. `0` (o padrão) desliga a janela: o card
     * nasce sempre, como hoje.
     *
     * Teto de 365 porque o que isto cobre é pós-venda imediato ("chegou
     * certinho?"), não o relacionamento inteiro com o cliente — e um número
     * fora da faixa é configuração torta, não intenção: cai em `0` (o
     * comportamento de sempre) em vez de segurar conversa por um ano por causa
     * de um dígito a mais.
     */
    pos_venda_dias: z.number().int().min(0).max(365).catch(0),
    /**
     * `duplicados_por_nome` (#4138): a tela Contatos › Duplicados também sugere
     * pares pelo NOME, na seção "Parecidos — confira".
     *
     * ⚠️ NASCE DESLIGADA em toda organização — e a régua é a mesma das vizinhas:
     * só o booleano `true` liga. Desligada, a rota não chama
     * `encontrarParecidosPorNome` nem lê as dispensas, e a seção nem aparece.
     *
     * O motivo de existir é o inverso do que a torna perigosa: em base de pessoa
     * física o nome repete e a sugestão vira ruído; em base de empresas
     * prospectadas é o único caminho medido para achar a mesma empresa com dois
     * telefones (spec 31, B1). Quem sabe qual dos dois mundos é o seu é quem
     * opera — não o produto. Nada aqui funde sozinho: a sugestão só abre a
     * conferência, e juntar continua sendo um clique de gestor.
     */
    duplicados_por_nome: z.boolean().catch(false),
    /**
     * `esconder_contatos_de_outros_vendedores` (#4381): no modo "Só os seus",
     * a lista de Contatos também passa a esconder as fichas que já são de outro
     * vendedor.
     *
     * ⚠️ NASCE DESLIGADA em toda organização — e a régua é a das vizinhas: só
     * o booleano `true` liga. Ausente, `false`, a string `"true"` ou lixo é
     * DESLIGADO; quem atualiza o produto não vê a lista de contatos mudar sem
     * alguém marcar a caixa.
     *
     * A opção só age quando as DUAS condições valem: `visibility_mode = 'own'`
     * E a chave é `true`. Nos outros modos ela é inerte. A decisão de quem é o
     * "contato do vendedor" mora na RLS (`fn_contact_scope()`, migration
     * 9696): criador da ficha, responsável por algum negócio do contato ou
     * responsável por alguma conversa dele. Contato sem dono continua visível.
     *
     * Lida pela tela/rota de Distribuição de atendimento
     * (`esconderContatosDeOutrosVendedoresLigado`) e pelo banco na policy de
     * leitura de `contacts`; as duas pontas usam a mesma régua.
     */
    esconder_contatos_de_outros_vendedores: z.boolean().catch(false),
    /**
     * `tag_de_contato_novo` (doc 436, opção B; ideia do #5441): a etiqueta que
     * a ficha recebe ao NASCER de uma conversa ou importação. Quem a aplica é o
     * banco, no ramo de INSERT de `fn_upsert_wa_contact` (migration 9611), que
     * lê esta chave com a mesma régua de `normalizarTag`.
     *
     * NASCE DESLIGADA: ausente, vazia ou que não é texto = nenhuma tag, o
     * comportamento de antes. Ficha que já existe nunca é tocada.
     */
    tag_de_contato_novo: z.string().optional().catch(undefined),
    /**
     * `atendente_remove_pessoa_sem_contato` (doc 544, opção B; #6399): quando o
     * ATENDENTE exclui o último contato de uma pessoa, a pessoa sai junto, como
     * já acontece com gerente e administrador.
     *
     * ⚠️ NASCE DESLIGADA, e a régua é a das vizinhas: só o booleano `true` liga.
     * Desligada vale a regra do doc 353 ("apagar segue com o Gerente"): o
     * atendente exclui o contato e a pessoa fica. Existe para a equipe sem
     * gerente (todos com papel de atendente), em que a pessoa sem contato não
     * teria quem a removesse. Ligada, dá ao atendente, na prática, o poder de
     * excluir pessoas (o texto da opção na tela diz isso; doc 544, B2). Lida por
     * `lib/crm-b2b/pessoa-vazia.ts`, que é o único lugar que decide quem leva a
     * pessoa junto.
     */
    atendente_remove_pessoa_sem_contato: z.boolean().catch(false),
  })
  .catch({
    cliente_pela_agenda: false,
    internal_contact_tags: [],
    team_contact_tags: [],
    telefone_de_ficha_vazia: false,
    nome_informado_no_atendimento: false,
    avisar_transferencia_no_whatsapp: true,
    aviso_transferencia_com_nome: false,
    cliente_pela_venda: false,
    pos_venda_dias: 0,
    duplicados_por_nome: false,
    esconder_contatos_de_outros_vendedores: false,
    tag_de_contato_novo: undefined,
    atendente_remove_pessoa_sem_contato: false,
  });

/**
 * `organizations.settings.notificacoes.conteudo_na_tela_bloqueada` — o que o
 * aviso do celular mostra com a tela bloqueada: nada além de "chegou algo"
 * (`oculto`), quem mandou sem a mensagem (`nome`), ou quem mandou e o começo
 * da mensagem (`nome_e_previa`). O padrão `nome` é decisão do dono do produto.
 *
 * Lido pelo funil do push (`lib/notifications/web_push.ts`) e pela rota
 * `conversations/[id]/aviso-de-mensagem`; gravado só por
 * `definirConteudoNaTelaBloqueada`.
 */
export const CONTEUDOS_NA_TELA_BLOQUEADA = ["oculto", "nome", "nome_e_previa"] as const;
export type ConteudoNaTelaBloqueada = (typeof CONTEUDOS_NA_TELA_BLOQUEADA)[number];
export const CONTEUDO_NA_TELA_BLOQUEADA_PADRAO: ConteudoNaTelaBloqueada = "nome";

export const conteudoNaTelaBloqueadaWriteSchema = z.enum(CONTEUDOS_NA_TELA_BLOQUEADA);

/**
 * `organizations.settings.notificacoes.cor_por_canal` — o aviso de mensagem
 * nova sai na cor da rede ou no neutro de sempre (#4094).
 *
 * Mora no MESMO nó `notificacoes` que a opção da tela bloqueada: é uma escolha
 * da empresa sobre os avisos, não uma preferência de aparelho, e uma tabela
 * nova para um booleano seria mais superfície (RLS, migration, backup) do que
 * a decisão pede. `true` é o padrão: quem já usa o produto recebe a cor sem
 * mexer em nada, e quem não gosta desliga num interruptor.
 */
export const COR_POR_CANAL_PADRAO = true;

export const notificacoesSettingsSchema = z
  .object({
    conteudo_na_tela_bloqueada: conteudoNaTelaBloqueadaWriteSchema.catch(CONTEUDO_NA_TELA_BLOQUEADA_PADRAO),
    cor_por_canal: z.boolean().catch(COR_POR_CANAL_PADRAO),
  })
  .catch({
    conteudo_na_tela_bloqueada: CONTEUDO_NA_TELA_BLOQUEADA_PADRAO,
    cor_por_canal: COR_POR_CANAL_PADRAO,
  });

/** A cor por canal está ligada nesta organização? Nunca lança. */
export function corPorCanalLigada(settings: unknown): boolean {
  const notificacoes =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).notificacoes
      : undefined;
  return notificacoesSettingsSchema.parse(notificacoes ?? {}).cor_por_canal;
}

/** O que aparece com a tela bloqueada nesta organização. Nunca lança. */
export function conteudoNaTelaBloqueada(settings: unknown): ConteudoNaTelaBloqueada {
  const notificacoes =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).notificacoes
      : undefined;
  return notificacoesSettingsSchema.parse(notificacoes ?? {}).conteudo_na_tela_bloqueada;
}

/** A regra "cliente pela agenda" está ligada nesta organização? Nunca lança. */
export function clientePelaAgendaLigado(settings: unknown): boolean {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  return crmSettingsSchema.parse(crm ?? {}).cliente_pela_agenda === true;
}

/**
 * As etiquetas de contato INTERNO desta organização, na forma em que o banco as
 * guarda (`normalizarTag`: minúscula, aparada, sem repetição). Nunca lança — um
 * jsonb torto devolve lista vazia, que é "nenhum contato é interno", o mesmo
 * estado de toda organização que nunca configurou a lista.
 */
export function tagsInternasDaOrg(settings: unknown): string[] {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  return normalizarTags(crmSettingsSchema.parse(crm ?? {}).internal_contact_tags);
}

/**
 * Lê `organizations.settings.crm.team_contact_tags` (#3534) já normalizada —
 * minúscula, aparada, sem repetição —, a MESMA forma que `tagsInternasDaOrg`.
 *
 * Ausente, jsonb torto ou lista com lixo → lista vazia: nenhum contato é da
 * equipe, e o produto se comporta exatamente como antes da chave existir.
 */
export function tagsDaEquipeDaOrg(settings: unknown): string[] {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  return normalizarTags(crmSettingsSchema.parse(crm ?? {}).team_contact_tags);
}

/**
 * A tag que a ficha nova recebe nesta organização (doc 436), já normalizada, ou
 * `null` quando a opção está desligada. Nunca lança: ausente, vazia ou lixo no
 * jsonb é `null`, a mesma leitura que o banco faz em `fn_upsert_wa_contact`.
 */
export function tagDeContatoNovoDaOrg(settings: unknown): string | null {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  const tag = normalizarTag(crmSettingsSchema.parse(crm ?? {}).tag_de_contato_novo ?? "");
  return tag === "" ? null : tag;
}

/**
 * O interruptor de #2593 está ligado nesta organização? **Desligado por
 * padrão**, e nunca lança.
 *
 * A régua é "SÓ O BOOLEANO `true` LIGA": ausente, `false`, a string `"true"`,
 * `1`, array ou qualquer lixo é DESLIGADO. É deliberadamente o mais
 * conservador dos dois lados — quem atualizar o produto sem abrir a tela
 * continua com a regra da spec 17 §4b intacta (o dado ouvido é proposto, não
 * gravado), e um `settings` torto nunca liga uma escrita automática por
 * acidente.
 */
export function telefoneDeFichaVaziaLigado(settings: unknown): boolean {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  return crmSettingsSchema.parse(crm ?? {}).telefone_de_ficha_vazia === true;
}

/**
 * As regras de CONTATO do bloco `settings.crm`, lidas de UMA vez (#3644).
 *
 * ⚠️ EXISTE PORQUE AGORA SÃO TRÊS CHAVES NO MESMO OBJETO. O nascimento do lead
 * decide o funil por duas delas (`cliente_pela_agenda` e `cliente_pela_venda`)
 * e a janela de pós-venda pela terceira: lendo chave por chave, seriam três
 * `select settings` na MESMA linha de `organizations` — no caminho quente da
 * ingestão, por mensagem recebida. Uma leitura só, três respostas.
 *
 * A régua é a das vizinhas: só o booleano `true` liga, `pos_venda_dias` fora de
 * 0–365 (ou torto) cai em `0`. Nunca lança.
 */
export interface RegrasDeCliente {
  /** `first_service_at` preenchido passa a contar como cliente (migration 0262). */
  pelaAgenda: boolean;
  /** Negócio ganho sem nada aberto conta como cliente (#3644). */
  pelaVenda: boolean;
  /** Janela, em dias, em que a conversa de quem acabou de comprar não abre card. */
  posVendaDias: number;
}

export function regrasDeCliente(settings: unknown): RegrasDeCliente {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  const lido = crmSettingsSchema.parse(crm ?? {});
  return {
    pelaAgenda: lido.cliente_pela_agenda === true,
    pelaVenda: lido.cliente_pela_venda === true,
    posVendaDias: lido.pos_venda_dias,
  };
}

/** A regra "cliente pela venda" está ligada nesta organização? Nunca lança. */
export function clientePelaVendaLigado(settings: unknown): boolean {
  return regrasDeCliente(settings).pelaVenda;
}

/**
 * A SUGESTÃO DE DUPLICADO PELO NOME está ligada nesta organização? **Desligada
 * por padrão**, e nunca lança (#4138).
 *
 * A régua é a mesma das outras chaves de `settings.crm`: só o booleano `true`
 * liga. Ausente — toda organização que já existia antes desta chave —, `false`,
 * a string `"true"` ou qualquer lixo é DESLIGADO, e a tela de Duplicados volta a
 * mostrar só os motivos fortes (telefone, e-mail, CPF, telefone em conflito).
 *
 * Lido pela rota da varredura (`app/api/v1/contacts/duplicates/route.ts`), que é
 * quem decide se chama `encontrarParecidosPorNome` e se lê as dispensas: a tela
 * não filtra nada por conta própria.
 */
export function duplicadosPorNomeLigado(settings: unknown): boolean {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  return crmSettingsSchema.parse(crm ?? {}).duplicados_por_nome === true;
}

/**
 * O ATENDENTE pode levar junto a pessoa cujo último contato ele excluiu? **Desligada
 * por padrão**, e nunca lança (doc 544, opção B; #6399).
 *
 * Só o booleano `true` liga; ausente, `false`, a string `"true"` ou lixo é
 * desligado. Gerente e administrador levam a pessoa junto com ou sem a opção.
 */
export function atendenteRemovePessoaSemContatoLigado(settings: unknown): boolean {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  return crmSettingsSchema.parse(crm ?? {}).atendente_remove_pessoa_sem_contato === true;
}

/**
 * A OPÇÃO "ESCONDER TAMBÉM OS CONTATOS DE OUTROS VENDEDORES" está ligada nesta
 * organização? **Desligada por padrão**, e nunca lança (#4381).
 *
 * A régua é a mesma das outras chaves de `settings.crm`: só o booleano `true`
 * liga. Ausente — toda organização que já existia antes desta opção —, `false`,
 * a string `"true"` ou lixo é DESLIGADO, e a leitura de `contacts` continua
 * sendo a da organização inteira.
 *
 * A opção só AGE quando o `visibility_mode` é `'own'`; quem decide isso é a
 * policy (`fn_contact_scope()`, migration 9696), que lê a MESMA chave no
 * banco. Esta função serve à tela e à rota, para as duas mostrarem o estado que
 * a RLS pratica.
 */
export function esconderContatosDeOutrosVendedoresLigado(settings: unknown): boolean {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  return crmSettingsSchema.parse(crm ?? {}).esconder_contatos_de_outros_vendedores === true;
}

/**
 * A OPÇÃO "ATENDENTES PODEM MEXER NA AGENDA DOS COLEGAS" (migration 0343,
 * issue #978) — a agenda como opção POR ORGANIZAÇÃO, LIGADA POR PADRÃO.
 *
 * Com ela DESLIGADA, o Atendente só mexe no compromisso de que é dono; Gerente
 * e Administrador seguem mexendo em tudo. Ligada, tudo é como sempre foi.
 *
 * ⚠️ A RÉGUA É "SÓ O `false` EXPLÍCITO DESLIGA", e é a MESMA do banco, que lê
 * `(settings->'colegas_podem_mexer_na_agenda') is distinct from 'false'::jsonb`
 * em `fn_colegas_podem_mexer_na_agenda`. Ausente — toda organização que já
 * existia antes desta migration —, `true`, a string `"true"` ou qualquer lixo
 * contam como LIGADO aqui e lá. É o que faz "padrão ligado" ser literalmente
 * "quem já instalou não vê mudança nenhuma". Se as duas réguas divergissem, a
 * tela mostraria desligada uma regra que o banco aplica — ou o contrário.
 *
 * ⚠️ NÃO mora em `settings.agenda`, e isso é decisão, não acaso:
 * `fn_agenda_settings` SUBSTITUI o objeto `settings.agenda` inteiro e recusa
 * chave que não sejam as duas que ele conhece, então a chave seria recusada por
 * ele e apagada na primeira vez que um Gerente salvasse os prazos. Chave
 * própria de topo, no mesmo espírito do `settings.crm` da migration 0262.
 *
 * Nunca lança: a tela mostra a regra que o banco aplica, e um jsonb torto não
 * pode derrubar Configurações.
 */
export function colegasPodemMexerNaAgendaLigado(settings: unknown): boolean {
  const raiz =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : undefined;
  return raiz?.colegas_podem_mexer_na_agenda !== false;
}

/**
 * A opção "MEET ABERTO" (#2063) — reunião criada pelo CRM com o link que
 * qualquer um com o link entra, sem "pedir para participar".
 *
 * RÉGUA "SÓ O `true` EXPLÍCITO LIGA", como `settings.crm.cliente_pela_agenda`:
 * a opção NASCE DESLIGADA em toda organização que já instalou, e o risco é
 * parte do desenho — quem tiver o link entra sem pedir. Ausente, `false`, a
 * string `"true"` ou qualquer lixo é desligado.
 *
 * Mora em chave PRÓPRIA de topo (`settings.google_meet_acesso_aberto`), no
 * mesmo espírito de `colegas_podem_mexer_na_agenda`: NÃO fica em
 * `settings.agenda`, porque `fn_agenda_settings` SUBSTITUI o objeto `agenda`
 * inteiro e recusa chave que não as duas que conhece — a chave seria apagada na
 * primeira vez que um Gerente salvasse os prazos.
 *
 * Nunca lança: um jsonb torto não pode derrubar Configurações.
 */
/** O AVISO DE RISCO da opção — a frase que a tela mostra ao lado do interruptor. */
export const AVISO_MEET_ABERTO =
  "⚠ Com o Meet aberto, quem tiver o link da reunião entra sozinho, sem que ninguém o admita. O link é a porta: não o publique onde circula livremente.";

export function meetAbertoLigado(settings: unknown): boolean {
  const raiz =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : undefined;
  return raiz?.google_meet_acesso_aberto === true;
}

/** Só true booleano autoriza preencher o nome vazio a partir do texto real do atendimento. */
export function nomeInformadoLigado(settings: unknown): boolean {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  return crmSettingsSchema.parse(crm ?? {}).nome_informado_no_atendimento === true;
}

/** Ausente liga; só o booleano `false` tira as transferências do Aviso no WhatsApp. */
export function avisoDeTransferenciaLigado(settings: unknown): boolean {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  return crmSettingsSchema.parse(crm ?? {}).avisar_transferencia_no_whatsapp;
}

/** Ausente DESLIGA; só o booleano `true` põe o primeiro nome no aviso de transferência. */
export function avisoDeTransferenciaComNomeLigado(settings: unknown): boolean {
  const crm =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).crm
      : undefined;
  return crmSettingsSchema.parse(crm ?? {}).aviso_transferencia_com_nome === true;
}

/**
 * `organizations.settings.memoria_da_ia.limite_do_aviso_tokens` — acima deste
 * peso a tela Memória da IA AVISA que a memória pesa. Só avisa: nada é
 * bloqueado nem cortado. A memória vai inteira no prompt de TODO agente,
 * várias leituras por mensagem, e cada empresa escolhe onde quer o aviso.
 *
 * Ausente (toda empresa que nunca escolheu) ou torto → o RECOMENDADO, que é o
 * limiar fixo que a tela tinha antes desta chave existir. Lido pela tela
 * (`app/app/ai/memory/page.tsx`); gravado só por `definirLimiteDoPesoDaMemoria`.
 */
export const LIMITE_RECOMENDADO_DO_PESO_DA_MEMORIA = 1_500;
/** Abaixo disto uma regra de duas frases já acende o aviso, e ele vira ruído. */
export const LIMITE_MINIMO_DO_PESO_DA_MEMORIA = 100;
/**
 * O documento aceita até 50 mil caracteres (≈14 mil tokens, `postSchema` de
 * `app/api/v1/ai/memory/route.ts`); 50 mil tokens é um quarto da janela de 200
 * mil dos modelos comuns. Um limite acima disso não avisa nada que importe.
 */
export const LIMITE_MAXIMO_DO_PESO_DA_MEMORIA = 50_000;

export const limiteDoPesoDaMemoriaWriteSchema = z
  .number()
  .int()
  .min(LIMITE_MINIMO_DO_PESO_DA_MEMORIA)
  .max(LIMITE_MAXIMO_DO_PESO_DA_MEMORIA);

/** O limite do aviso de peso da memória nesta organização. Nunca lança. */
export function limiteDoPesoDaMemoria(settings: unknown): number {
  const raiz =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : undefined;
  const bloco = raiz?.memoria_da_ia;
  const valor =
    bloco && typeof bloco === "object" && !Array.isArray(bloco)
      ? (bloco as Record<string, unknown>).limite_do_aviso_tokens
      : undefined;
  return limiteDoPesoDaMemoriaWriteSchema.catch(LIMITE_RECOMENDADO_DO_PESO_DA_MEMORIA).parse(valor);
}

/**
 * `organizations.settings.memoria_da_ia.aprovar_anotacoes_do_agente` — a anotação
 * do agente na memória da empresa espera uma pessoa aprovar antes de valer?
 *
 * LIGADA por padrão: só o booleano `false` desliga; ausente ou torto é ligada.
 * Lida por `crm_save_org_memory` (via `anotacaoEsperaAprovacao`) e pela tela
 * Memória da IA; gravada só por `definirAprovacaoDasAnotacoes`.
 */
export function aprovarAnotacoesDoAgente(settings: unknown): boolean {
  const bloco = (settings as { memoria_da_ia?: unknown } | null | undefined)?.memoria_da_ia;
  return (
    (bloco as { aprovar_anotacoes_do_agente?: unknown } | null | undefined)
      ?.aprovar_anotacoes_do_agente !== false
  );
}

/**
 * O MÓDULO DE OUVIDORIA (#3611, fatia 1) — `settings.ouvidoria`.
 *
 * A empresa LIGA o módulo para si: recebe manifestações (reclamação, denúncia,
 * elogio, sugestão) que ganham protocolo próprio e NÃO viram cartão no funil.
 * Quem grava é `lib/ouvidoria/registro.ts`; quem lê é
 * `lib/ouvidoria/leitura.ts`. Este bloco é o CONTRATO do jsonb — a leitura
 * existe UMA vez para o serviço, a tela (fatia seguinte) e qualquer script não
 * divergirem.
 *
 * ─── Por que jsonb e não coluna ──────────────────────────────────────────────
 * É preferência da organização, sem invariante que o banco prove sozinho: o
 * resto do estado do módulo (o e-mail do aviso; os perfis autorizados, numa
 * fatia seguinte) é decisão de empresa, não uma coluna da
 * manifestação. A manifestação em si é TABELA (`ouvidoria_manifestacoes`,
 * migration 9040) — protocolo, unicidade e privacidade não cabem em jsonb.
 *
 * ─── Régua de leitura ────────────────────────────────────────────────────────
 * Só o `true` EXPLÍCITO liga, a mesma de `settings.entrada_do_inbox.ativa` e de
 * `settings.crm.cliente_pela_agenda`: ausente, `false`, `"true"` ou lixo é
 * DESLIGADO — e desligado é "nenhuma manifestação é aceita", que é o estado de
 * TODA instalação que já existe. Quem desliga não perde o acervo: a leitura das
 * manifestações já recebidas continua valendo para os administradores (decisão
 * de `lib/ouvidoria/leitura.ts`), porque fechar a porta de entrada não pode
 * apagar o que a ouvidoria precisa responder.
 *
 * ⚠️ O VALOR É JSONB ESCRITO POR FORA (script, seed, API antiga) e não passa
 * pelo zod de escrita; por isso o `.catch` de cada campo. Um jsonb torto
 * desliga o módulo em silêncio, nunca lança — esta leitura roda no caminho do
 * registro, e um throw ali derrubaria o atendimento.
 */
export const OUVIDORIA_CHAVE = "ouvidoria";

export const emailDoAvisoSchema = z
  .string()
  .trim()
  .max(254)
  .pipe(z.union([z.literal("").transform(() => null), z.email()]));

export const ouvidoriaSchema = z
  .object({
    /** A porta de ENTRADA do módulo. Ausente/`false`/lixo = desligado. */
    ativa: z.boolean().catch(false),
    email_do_aviso: emailDoAvisoSchema.nullable().catch(null),
  })
  .catch({ ativa: false, email_do_aviso: null });

export type OuvidoriaDaOrganizacao = z.infer<typeof ouvidoriaSchema>;

/** O bloco lido de `organizations.settings`. Nunca lança. */
export function ouvidoriaDeclarada(settings: unknown): OuvidoriaDaOrganizacao {
  const raiz =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : undefined;
  return ouvidoriaSchema.parse(raiz?.[OUVIDORIA_CHAVE] ?? {});
}

/** Atalho booleano para quem só precisa saber se o módulo aceita registro. */
export function ouvidoriaLigada(settings: unknown): boolean {
  return ouvidoriaDeclarada(settings).ativa === true;
}

/**
 * O MÓDULO HOTELARIA POR EMPRESA (migration 9636) — `settings.hotelaria.ativa`.
 *
 * A instalação instala o módulo (ADR-0002, `modulos_instalados`); a EMPRESA
 * ainda decide usá-lo. Numa instalação de agência, o cliente que não é hotel
 * não vê menu, gatilho, ferramenta da IA, bloco da conversa nem rota da
 * hotelaria. As duas decisões se somam em `capacidadesLigadas`
 * (`lib/organizacao/capacidades.ts`) e em `hotelariaLigada`
 * (`lib/hotelaria/modulo.ts`), nunca em cada consumidor.
 *
 * Mesma régua de `ouvidoria`: só o `true` EXPLÍCITO liga; ausente, `false`,
 * `"true"` ou lixo é desligado, e a leitura nunca lança (o jsonb pode ter sido
 * escrito por fora, sem passar pelo zod de escrita).
 */
export const HOTELARIA_CHAVE = "hotelaria";

export const hotelariaSchema = z
  .object({
    /** Ausente/`false`/lixo = desligado. */
    ativa: z.boolean().catch(false),
  })
  .catch({ ativa: false });

export type HotelariaDaOrganizacao = z.infer<typeof hotelariaSchema>;

/** O bloco lido de `organizations.settings`. Nunca lança. */
export function hotelariaDeclarada(settings: unknown): HotelariaDaOrganizacao {
  const raiz =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : undefined;
  return hotelariaSchema.parse(raiz?.[HOTELARIA_CHAVE] ?? {});
}

/** A chave da EMPRESA, sozinha. O módulo da instalação é somado por quem chama. */
export function hotelariaAtivaNaEmpresa(settings: unknown): boolean {
  return hotelariaDeclarada(settings).ativa === true;
}

/**
 * O MÓDULO TRABALHADORES POR EMPRESA — `settings.trabalhadores`. Só o `true` EXPLÍCITO liga, como na
 * hotelaria. Quem grava é `gravarConfiguracao` (`lib/trabalhadores/modulo-configuracao.ts`).
 */
export const TRABALHADORES_CHAVE = "trabalhadores";

// Os números de `LIMITES` (`lib/trabalhadores/contratos.ts`), que o núcleo não importa: um teste compara.
export const trabalhadoresSchema = z.object({
  ativa: z.boolean().catch(false),
  /** Tetos da empresa, somando todos os trabalhadores. */
  execucoes_por_dia: z.number().int().min(1).max(24).catch(24),
  custo_por_mes_centavos: z.number().int().min(100).max(100_000).catch(1000),
  espera_longa_minutos: z.number().int().min(5).max(1440).catch(60),
  /** Id do canal → minutos. Canal fora daqui usa `espera_longa_minutos`. */
  espera_longa_por_canal: z.record(z.string(), z.number().int().min(5).max(1440)).catch({}),
  espera_so_no_horario: z.boolean().catch(false),
});

export type TrabalhadoresDaOrganizacao = z.infer<typeof trabalhadoresSchema>;

/** O bloco lido de `organizations.settings`. Nunca lança. */
export function trabalhadoresDeclarados(settings: unknown): TrabalhadoresDaOrganizacao {
  const raiz = z.record(z.string(), z.unknown()).catch({}).parse(settings);
  return trabalhadoresSchema.parse(z.record(z.string(), z.unknown()).catch({}).parse(raiz[TRABALHADORES_CHAVE]));
}

export function trabalhadoresAtivosNaEmpresa(settings: unknown): boolean {
  return trabalhadoresDeclarados(settings).ativa;
}

/**
 * A RECORRÊNCIA DO NEGÓCIO GANHO (#3602, doc 312 = A) —
 * `settings.financeiro.recorrencia_no_ganho`.
 *
 * Ligada, ganhar um negócio com `recurring_value_cents` cria o molde mensal no
 * financeiro (`lib/financeiro/recorrencia-do-negocio.ts`). Desligada de
 * fábrica: cobrança automática não liga sozinha em quem atualiza. Só o `true`
 * EXPLÍCITO liga (a régua de `ouvidoriaLigada`); ausente, `"true"` ou lixo é
 * desligado. Nunca lança: roda no fecho do negócio.
 *
 * ponytail: ainda sem porta de escrita — o interruptor na tela chega na fatia
 * seguinte ao #4264 (issue #3602), que pôs todas as portas de ganho e de perda
 * na mesma regra.
 */
export function recorrenciaNoGanhoLigada(settings: unknown): boolean {
  const raiz =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : undefined;
  const financeiro = raiz?.financeiro;
  return (
    !!financeiro &&
    typeof financeiro === "object" &&
    (financeiro as Record<string, unknown>).recorrencia_no_ganho === true
  );
}

/**
 * A ENTRADA AUTOMÁTICA NO FUNIL (#3603, fatia 1) — `settings.entrada_automatica_no_funil`.
 *
 * Um interruptor, e só isso: `{ ativa: boolean }`. Ligado, a conversa que o
 * PRÓPRIO CRM abre (a porta `ensureConversation`: "Iniciar conversa" do Inbox,
 * ficha do contato, lembrete de agenda e de tarefa, ferramenta de início de
 * conversa do agente de IA) ganha negócio como a conversa que CHEGA já ganha.
 * A que chega entra sempre, e esta chave não muda nada nela.
 *
 * ─── O destino não é escolhido aqui ──────────────────────────────────────────
 * Opção (a), decidida na thread do #3616: o card nasce no MESMO destino da
 * entrada — o funil `is_default`, na etapa de `settings.entrada_do_inbox` do
 * funil (ou na primeira aberta), e o funil de clientes quando a regra de
 * cliente vale. Quem decide é `garantirLeadDaConversa`; quem aplica esta chave
 * é `lib/leads/entrada-automatica-no-funil.ts`. Um segundo destino configurável
 * seriam duas respostas para "onde entra o contato novo?".
 *
 * ─── Régua de leitura ────────────────────────────────────────────────────────
 * Só o `true` EXPLÍCITO liga (a mesma de `settings.crm.cliente_pela_agenda` e de
 * `settings.entrada_do_inbox.ativa`): ausente, `false`, `"true"` ou lixo é
 * DESLIGADO, e desligado é "nenhum negócio nasce por esta porta" — o estado de
 * toda instalação que já existe.
 *
 * ⚠️ `pipeline_id`/`stage_id` gravados por uma versão anterior deste PR são
 * IGNORADOS na leitura (o objeto do zod descarta chave desconhecida): não
 * escolhem funil e não impedem a chave de ligar.
 *
 * Nunca lança: um jsonb torto não pode derrubar a abertura de uma conversa.
 */
export const ENTRADA_AUTOMATICA_NO_FUNIL_CHAVE = "entrada_automatica_no_funil";

export const entradaAutomaticaNoFunilSchema = z
  .object({ ativa: z.boolean().catch(false) })
  .catch({ ativa: false });

export type EntradaAutomaticaNoFunil = z.infer<typeof entradaAutomaticaNoFunilSchema>;

/** O bloco lido de `organizations.settings`. Nunca lança. */
export function entradaAutomaticaNoFunilDeclarada(settings: unknown): EntradaAutomaticaNoFunil {
  const raiz =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : undefined;
  return entradaAutomaticaNoFunilSchema.parse(raiz?.[ENTRADA_AUTOMATICA_NO_FUNIL_CHAVE] ?? {});
}
