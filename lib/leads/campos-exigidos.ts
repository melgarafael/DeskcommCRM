/**
 * OS CAMPOS QUE O FUNIL EXIGE — a pergunta única de TODOS os caminhos que mudam
 * etapa ou encerram (issue #1536).
 *
 * ─── O defeito que este arquivo fecha ──────────────────────────────────────
 *
 * `customFieldSchema.required` existia e não obrigava nada: aparecia como
 * asterisco no editor de ficha e nenhum caminho de escrita o consultava. Dá
 * para mover um negócio para "Proposta enviada" sem a data prevista, e fechá-lo
 * como perdido sem dizer de quem — a métrica de ganho e de concorrência nasce
 * vazia. O motivo da perda já tinha regra (issue #917, `motivo-da-perda.ts`);
 * isto é a generalização daquele padrão para QUALQUER campo declarado.
 *
 * ─── Uma função, seis caminhos ─────────────────────────────────────────────
 *
 * `validaCamposExigidos` é a ÚNICA decide-exigência do servidor. Quem a chama:
 *
 *   - `POST /api/v1/leads/[id]/move`  (arrasto no quadro)
 *   - `POST /api/v1/leads/bulk`       (movimento em lote)
 *   - `lib/leads/encerramento.ts`     (botão ganhar/perder, `/win`, `/lose`,
 *                                      clone da origem, `crm_close_demand`,
 *                                      ação `create_or_move_lead` no fecho)
 *   - `moveLeadHandler`               (MCP `crm_move_lead_stage`, ações)
 *
 * Duas respostas desta função divergiram no passado e por isso a decisão mora
 * num módulo só: uma rota que exigia e outra que não exigia é o mesmo defeito
 * da #917 com outro nome.
 *
 * ─── O que conta como preenchido ───────────────────────────────────────────
 *
 * Valor ausente é `undefined`, `null`, string em branco (depois de aparar) e
 * array vazio. `false` e `0` são RESPOSTAS e passam — uma checkbox respondida
 * "não" e um valor zero foram preenchidos; tratá-los como vazios faria um
 * booleano exigido ser impossível de satisfazer. `NaN`/`""` de número caem na
 * string/ausência conforme o valor gravado.
 *
 * ─── Compatibilidade ───────────────────────────────────────────────────────
 *
 * Um funil SEM `obrigatorio_em` num campo devolve `faltando: []` para qualquer
 * destino — é a regressão que o critério de aceite nº 3 veda: o comportamento de
 * hoje tem de sobreviver byte a byte. `required: true` (o asterisco antigo)
 * NÃO entra nesta decisão: ele continua significando "destaque no formulário".
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
import { camposDoFunil, escopoDoCampo } from "@/lib/leads/campos-do-funil";
import { logger } from "@/lib/logger";
import { camposVisiveis } from "@/lib/schemas/mostrar-quando";
import type { CustomFieldDef } from "@/lib/schemas/settings";

/**
 * O TETO DA LISTA NA RECUSA (#5181, item 3).
 *
 * A issue pede "até uns 10, para não ficar enorme"; o funil aceita cadastrar
 * até 50. Acima de 10 a frase fecha com `…` — os aceitos continuam todos
 * válidos, o que muda é só quanto cabe na mensagem.
 */
const MAX_MOTIVOS_NA_RECUSA = 10;

/**
 * `crm_pipelines.settings` do funil do lead — a carga que TODOS os caminhos
 * fazem antes de validar.
 *
 * ⚠️ FAIL-OPEN, e por decisão escrita: settings indisponível (erro de rede,
 * dublê de teste que não serve a tabela, id malformado) devolve `null`, que
 * valida como "nada exigido". A exigência é opt-in por configuração de funil,
 * e uma janela sem ela deixa o sistema como era ANTES desta issue; derrubar o
 * arrasto ou o encerramento porque a LEITURA das configurações falhou trocaria
 * um dado incompleto por uma operação impossível — e o caminho do "nada mudou"
 * é justamente o que o critério de aceite nº 3 manda preservar.
 *
 * Em erro de `error` (não-exceção) também não há 500 aqui: quem decide se a
 * escrita pode acontecer é quem chama `validaCamposExigidos`, e esta função só
 * traz o que o funil declarou.
 */
export async function settingsDoFunil(
  supabase: SupabaseClient,
  pipelineId: string | null | undefined,
  organizationId: string,
): Promise<unknown> {
  if (!pipelineId) return null;
  try {
    const { data, error } = await supabase
      .from("crm_pipelines")
      .select("settings")
      .eq("id", pipelineId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (error) return null;
    return (data as { settings?: unknown } | null)?.settings ?? null;
  } catch {
    return null;
  }
}

/** Um campo que a escrita pede e o lead não tem: chave + rótulo para a tela. */
export interface CampoFaltando {
  chave: string;
  rotulo: string;
  /**
   * O tipo do campo (`text`, `date`, `select`…) e as opções de um `select` —
   * ADITIVO ao contrato `{chave, rotulo}` da issue: a tela do diálogo precisa
   * dele para renderizar o input certo (uma data pede calendário, um select
   * pede as opções cadastradas). Quem só lê `chave`/`rotulo` não muda nada.
   */
  tipo?: CustomFieldDef["type"];
  opcoes?: { value: string; label: string }[];
}

/** O veredito: lista vazia = pode escrever. */
export interface VereditoDeCampos {
  faltando: CampoFaltando[];
}

/** O que a escrita faz com o negócio — os três gatilhos de exigência. */
export interface DestinoDaEscrita {
  /** Etapa de destino da escrita (para `obrigatorio_em.etapas`). */
  stageId?: string | null;
  /** `won`/`lost` quando a escrita fecha o negócio; `null` quando só move. */
  desfecho?: "won" | "lost" | null;
}

interface EntradaDeCampos {
  lead: Record<string, unknown>;
  /** `crm_pipelines.settings` cru (ou `null` — funil desconhecido = nada exigido). */
  settingsDoFunil: unknown;
  destino: DestinoDaEscrita;
  /**
   * O motivo de ganho que esta escrita traz (rota `/win`, `crm_close_demand`).
   * Vem separado porque ele NÃO mora em `custom_fields`: é coluna própria
   * (`crm_leads.won_reason`) e o lead recém-lido ainda não o tem.
   */
  motivoDeGanho?: string | null;
  /**
   * Os valores que a escrita TRAZ junto (o diálogo de campos obrigatórios
   * reenvia o move com eles — issue #1536). A validação olha o VALOR
   * COMBINADO (`lead.custom_fields` + propostos), senão a segunda tentativa
   * cairia na mesma recusa da primeira: o lead ainda não foi gravado.
   */
  customFieldsPropostos?: Record<string, unknown> | null;
  /**
   * As chaves de campo `file` que TÊM anexo em `crm_lead_attachments` (#3229) —
   * de `camposComAnexo()`. Campo de arquivo não se lê de `custom_fields`: a
   * lista lá seria uma segunda fonte, e um `custom_fields` forjado passaria a
   * régua sem arquivo nenhum. Ausente = nenhum anexo — e por isso a CRIAÇÃO
   * precisa da opção abaixo: o negócio que ainda vai nascer não tem como ter
   * anexo, e sem `semAnexosAinda` a exigência vira impossibilidade (#3433).
   */
  camposComAnexo?: ReadonlySet<string> | null;
  /**
   * A CRIAÇÃO de um negócio: o anexo é do negócio (`crm_lead_attachments.lead_id`)
   * e só pode ser enviado DEPOIS que ele existe, então o campo `file` não é
   * cobrado aqui (#3433). Volta a ser cobrado no próximo move, no lote ou no
   * fechamento, onde o servidor lê os anexos de verdade (`camposComAnexo`).
   *
   * Só os caminhos de criação passam esta opção (`createLeadHandler` e o
   * `NewLeadDialog`). Ela é explícita de propósito: um padrão "ausente = pula"
   * teria afrouxado o move em silêncio, que é o caminho em que o arquivo PODE
   * existir.
   */
  semAnexosAinda?: boolean;
}

/** `undefined`/`null`/branco/array vazio são ausência; `false` e `0` são resposta. */
function valorPreenchido(valor: unknown): boolean {
  if (valor === undefined || valor === null) return false;
  if (typeof valor === "string") return valor.trim().length > 0;
  if (Array.isArray(valor)) return valor.length > 0;
  return true;
}

/**
 * Quais campos `file` exigíveis deste funil têm anexo neste negócio (#3229).
 *
 * Só consulta quando o funil TEM campo de arquivo com `obrigatorio_em`: todo
 * funil sem ele (o caso comum) não paga a ida ao banco. `organization_id` vai
 * explícito porque metade dos chamadores usa o cliente admin.
 *
 * Falha FECHADA: sem a leitura, o campo conta como vazio e a escrita é
 * recusada com a lista do que falta — melhor pedir o anexo de novo do que
 * mover o negócio sem o documento que o funil exige.
 */
export async function camposComAnexo(
  supabase: SupabaseClient,
  settings: unknown,
  organizationId: string,
  leadId: string,
): Promise<ReadonlySet<string>> {
  const exigiveis = camposDoFunil(settingsComoRecord(settings)).some(
    (campo) => campo.type === "file" && campo.obrigatorio_em,
  );
  if (!exigiveis) return new Set();
  const { data, error } = await supabase
    .from("crm_lead_attachments")
    .select("field_key")
    .eq("organization_id", organizationId)
    .eq("lead_id", leadId);
  if (error) {
    logger.warn("[campos-exigidos] anexos não lidos; o campo de arquivo conta como vazio", {
      leadId,
      erro: error.message,
    });
    return new Set();
  }
  return new Set(((data ?? []) as { field_key: string }[]).map((linha) => linha.field_key));
}

/** O `settings` do funil como record tolerante — lixo vira objeto vazio. */
function settingsComoRecord(settings: unknown): Record<string, unknown> {
  return settings && typeof settings === "object" && !Array.isArray(settings)
    ? (settings as Record<string, unknown>)
    : {};
}

/**
 * O campo é exigido NESTE destino? — a régua de `obrigatorio_em`.
 *
 * `etapas` compara por ID (a mesma comparação que a tela faz ao montar o
 * diálogo); `ao_ganhar`/`ao_perder` valem para a escrita que fecha o negócio.
 * Um campo sem `obrigatorio_em` nunca é exigido — este é o caminho da
 * compatibilidade, e é o mais comum: todo funil instalado hoje está aqui.
 */
function campoExigidoNoDestino(
  campo: CustomFieldDef,
  destino: DestinoDaEscrita,
): boolean {
  const regra = campo.obrigatorio_em;
  if (!regra) return false;
  if (destino.stageId && regra.etapas?.includes(destino.stageId)) return true;
  if (destino.desfecho === "won" && regra.ao_ganhar) return true;
  if (destino.desfecho === "lost" && regra.ao_perder) return true;
  return false;
}

/**
 * OS CAMPOS QUE ESTE DESTINO EXIGE — a lista, não o veredito.
 *
 * É o recorte que a régua de baixo percorre, e é a MESMA pergunta que a TELA
 * precisa fazer para saber o que desenhar (issue #3038): o `NewLeadDialog`
 * monta o formulário com esta lista em vez de reimplementar `obrigatorio_em`
 * — duas cópias da regra divergiriam, e a tela voltaria a esconder um campo
 * que o servidor cobra.
 *
 * Campo do CONTATO (issue #2791) fica de fora: ele nem aparece no card, e o
 * valor mora em `contacts.custom_fields` — exigi-lo numa etapa do funil
 * barraria o negócio por um campo que a tela do funil não mostra. Marcas de
 * `obrigatorio_em` num campo `contato` são inertes.
 *
 * A VISIBILIDADE (`mostrar_quando`, #2728) NÃO é decidida aqui: ela depende dos
 * valores, e quem os tem em mãos é a régua (a lista de `faltando`) e o
 * `CustomFieldsEditor` no formulário.
 */
export function camposExigidosNoDestino(
  settingsDoFunil: unknown,
  destino: DestinoDaEscrita,
): CustomFieldDef[] {
  return camposDoFunil(settingsComoRecord(settingsDoFunil)).filter(
    (campo) => escopoDoCampo(campo) === "negocio" && campoExigidoNoDestino(campo, destino),
  );
}

/**
 * Devolve o que FALTA para esta escrita poder acontecer — nunca decide se a
 * escrita acontece (quem escreve é quem chama, e a recusa é 422 com esta lista
 * em `details.faltando`).
 *
 * A lista sai em ordem de cadastro dos campos, com `chave` (o que o PATCH do
 * dossiê espera) e `rotulo` (o que a pessoa lê): a tela monta o diálogo só com
 * o que falta, e a IA devolve os dois ao modelo para ele perguntar ao cliente.
 */
export function validaCamposExigidos(entrada: EntradaDeCampos): VereditoDeCampos {
  const faltando: CampoFaltando[] = [];
  const settings = settingsComoRecord(entrada.settingsDoFunil);
  const valores = {
    ...((entrada.lead.custom_fields as Record<string, unknown> | null | undefined) ?? {}),
    ...(entrada.customFieldsPropostos ?? {}),
  };

  const campos = camposDoFunil(settings);
  const visiveis = new Set(camposVisiveis(campos, valores).map((campo) => campo.key));

  // Escopo (só campo do NEGÓCIO) e destino (`obrigatorio_em`) são filtrados
  // pelo recorte compartilhado com a tela — ver `camposExigidosNoDestino`.
  for (const campo of camposExigidosNoDestino(settings, entrada.destino)) {
    // O campo OCULTO pela condição não é cobrado (issue #2728): quem não o
    // vê na ficha não tem como preenchê-lo, e barar a escrita por um campo
    // que a tela escondeu transformaria "esconder" em "travar". O valor que
    // ele já tinha continua no lead — esta função só decide se PERGUNTA.
    if (!visiveis.has(campo.key)) continue;
    // A CRIAÇÃO não cobra o arquivo (#3433): o anexo é do negócio que ainda vai
    // nascer. Sem esta linha o campo `file` conta sempre como vazio na criação
    // (não há `camposComAnexo` para ler) e a etapa que exige documento vira
    // impossível de entrar — nem pela tela, nem pela API, nem pela captação.
    if (campo.type === "file" && entrada.semAnexosAinda) continue;
    const preenchido =
      campo.type === "file"
        ? (entrada.camposComAnexo?.has(campo.key) ?? false)
        : valorPreenchido(valores[campo.key]);
    if (preenchido) continue;
    faltando.push({
      chave: campo.key,
      rotulo: campo.label,
      tipo: campo.type,
      ...(campo.options ? { opcoes: campo.options } : {}),
    });
  }

  // O MOTIVO DE GANHO NATIVO (issue #1536): coluna própria, lista própria,
  // opt-in por funil. Sem `won_reason_required` no settings ele nunca entra —
  // de novo, o caminho do "nada mudou" é o padrão.
  if (
    entrada.destino.desfecho === "won" &&
    settings.won_reason_required === true &&
    !valorPreenchido(entrada.motivoDeGanho ?? entrada.lead.won_reason)
  ) {
    faltando.push({ chave: "won_reason", rotulo: "Motivo do ganho" });
  }

  return { faltando };
}

/**
 * A recusa pronta, no idioma pedido — o texto que todas as rotas devolvem.
 * A lista de faltando vai no `details`, nunca na frase: a frase é para quem
 * lê no toast, o `details` é para quem programa contra a API.
 */
export function recusaDeCamposObrigatorios(
  faltando: CampoFaltando[],
  idioma?: Idioma | null,
): { codigo: "required_fields_missing"; mensagem: string } {
  // Só o rótulo nativo tem tradução; o de campo personalizado é texto do funil.
  const nomes = faltando
    .map((c) =>
      c.chave === "won_reason" ? traduzir("Motivo do ganho", idioma ?? IDIOMA_PADRAO) : c.rotulo,
    )
    .join(", ");
  return {
    codigo: "required_fields_missing",
    mensagem: traduzir(
      "Preencha os campos obrigatórios antes de continuar: {campos}.",
      idioma ?? IDIOMA_PADRAO,
    ).replace("{campos}", nomes),
  };
}

/**
 * O motivo de ganho está no vocabulário do funil? — espelho de
 * `recusaDeMotivoForaDoVocabulario`, com DUAS diferenças honestas:
 *
 * 1. Não há trigger para o ganho no banco (a CHECK `crm_leads_lost_reason_required`
 *    é só da perda), então quem aplica é esta função, no servidor.
 * 2. Sem `settings.won_reasons` cadastrado o motivo é TEXTO LIVRE — a lista
 *    amplia quando existe, e não existe por padrão. Exigir lista vazia seria
 *    tornar `won_reason_required` impossível de satisfazer.
 *
 * Devolve `null` quando não há o que recusar (sem motivo, ou motivo aceito).
 */
export function recusaDeMotivoDoGanho(input: {
  motivo?: string | null;
  settingsDoFunil: unknown;
  idioma?: Idioma | null;
}): { codigo: "won_reason_invalid"; mensagem: string } | null {
  const motivo = (input.motivo ?? "").trim();
  if (motivo.length === 0) return null;

  const cadastrados = settingsComoRecord(input.settingsDoFunil).won_reasons;
  if (!Array.isArray(cadastrados) || cadastrados.length === 0) return null;

  const aceitos = new Set(
    cadastrados.filter((v): v is string => typeof v === "string"),
  );
  if (aceitos.has(motivo)) return null;

  const idioma = input.idioma ?? IDIOMA_PADRAO;

  // Só entra na frase o motivo que a ENTRADA consegue casar: a comparação é
  // por igualdade depois do `trim`, então " Renovação " nunca seria aceito.
  // Uma lista que só tem itens assim não pode virar "Use um destes:" vazio.
  const lista = [...aceitos].filter((m) => m.length > 0 && m === m.trim());
  if (lista.length === 0) {
    return {
      codigo: "won_reason_invalid",
      mensagem: traduzir(
        "Este motivo de ganho não está na lista do funil. Escolha um dos motivos cadastrados.",
        idioma,
      ),
    };
  }

  const visiveis = lista.slice(0, MAX_MOTIVOS_NA_RECUSA).join(", ");
  const fim = lista.length > MAX_MOTIVOS_NA_RECUSA ? "…" : ".";
  return {
    codigo: "won_reason_invalid",
    mensagem: traduzir(
      "Este motivo de ganho não está na lista do funil. Use um destes: {motivos}",
      idioma,
    ).replace("{motivos}", () => `${visiveis}${fim}`),
  };
}
