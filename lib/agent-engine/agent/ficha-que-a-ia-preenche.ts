/**
 * "A IA PREENCHE ESTE CAMPO" (issue #5317) — a OPÇÃO por funil, e o que ela
 * acrescenta ao turno quando está ligada.
 *
 * ── O QUE FOI MEDIDO, E POR QUE O CONSERTO NÃO É OUTRO AJUSTE DE PROMPT ──────
 *
 * Numa instalação 1.126.0 as ferramentas de ficha estavam montadas em cada
 * resposta e o modelo não chamou `crm_list_leads` nem `crm_update_lead` uma vez
 * sequer: os dados foram para a anotação do contato e para a qualificação do
 * motor. Dois ajustes de prompt e uma ferramenta de listagem depois, nada mudou.
 *
 * A causa é ESTRUTURAL, e são três peças, cada uma medida no código:
 *
 *  1. `lib/mcp/tools/leads.ts:654` — `custom_fields` é `z.record` SEM descrição:
 *     o modelo recebe um saco de chaves livres e nenhuma das chaves do funil.
 *     Ele teria de ADIVINHAR `key`, tipo e opções.
 *  2. `lib/leads/campos-do-funil.ts` + `lib/agent-engine/agent/negocio-do-followup.ts:91`
 *     — só campo com valor entra no bloco do negócio. O campo que se quer
 *     preencher é justamente o VAZIO, e é ele o único que NUNCA aparece: o
 *     modelo vê a ficha sem o alvo.
 *  3. `lib/ai/runtime/tools.ts:290` — `description: def.description` publica a
 *     MESMA descrição para todo funil, sem gatilho e sem campo alvo. Nada no
 *     turno diz "quando o cliente informar X, grave em Y".
 *
 * Somadas: a ferramenta existe, o alvo não. Quem não vê o alvo não erra por
 * falta de vontade — erra por falta de informação, e é por isso que reescrever
 * o prompt não mudou nada.
 *
 * ── O QUE ESTA OPÇÃO MUDA ───────────────────────────────────────────────────
 *
 * Ligada por campo (`pipeline.settings.fields[].ia_preenche = true`), a opção:
 *   a. NÃO acrescenta `crm_update_lead` ao conjunto do turno (decisão do #5456,
 *      item 3): a caixa só enriquece o que já existe quando a versão publicada
 *      do agente já traz a ferramenta; sem ela, a tela avisa que a opção não
 *      tem efeito;
 *   b. DECLARA o campo alvo na descrição da ferramenta — chave, rótulo, tipo,
 *      opções, orientação e valor atual, inclusive os vazios;
 *   c. acrescenta ao `system` o bloco com o GATILHO ("quando o cliente
 *      informar…") e a regra de não sobrescrever o que uma pessoa escreveu —
 *      e só quando o agente já tem a ferramenta da ficha.
 *
 * Desligada — e é o padrão, porque a ausência da chave é o desmarcado — as
 * coisas NÃO ACONTECEM e o turno é byte a byte o de hoje.
 *
 * Tudo aqui é PURO (menos `carregarCamposDaFichaDoTurno`), para o teste dos dois
 * estados provar por CONSTRUÇÃO o que entra no conjunto e no prompt, sem
 * chamada de modelo.
 */
import { camposDoFunil, camposPreenchiveisPelaIa } from "@/lib/leads/campos-do-funil";
import { resolveActiveLeadForContact } from "@/lib/leads/active-lead";
import type { LeadStatus } from "@/lib/types/leads";
import type { CustomFieldDef } from "@/lib/schemas/settings";

/** A ferramenta que escreve a ficha do negócio. Uma só, de propósito. */
export const FERRAMENTA_DA_FICHA = "crm_update_lead";

/**
 * Tipos que a IA NÃO preenche, mesmo com a caixa marcada.
 *
 * `file` é URL de storage (o modelo inventaria um link morto) e `currency` é o
 * valor do negócio, que tem campo próprio e conferência de dinheiro — a issue
 * deixa os dois fora de propósito.
 */
export const TIPOS_FORA_DA_FICHA: ReadonlySet<string> = new Set(["file", "currency"]);

/**
 * Os campos que a IA preenche, unidos pelos funis que ESTE agente opera.
 *
 * A união é por CHAVE (primeira definição vence), a mesma régua de
 * `camposPorEscopoDosFunis`: dois funis com a mesma chave não podem virar duas
 * linhas no prompt com orientações diferentes.
 */
export function camposDaFichaQueAIAPreenche(
  settingsDosFunis: readonly unknown[],
): CustomFieldDef[] {
  const vistos = new Set<string>();
  const out: CustomFieldDef[] = [];
  for (const settings of settingsDosFunis) {
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) continue;
    for (const campo of camposPreenchiveisPelaIa(camposDoFunil(settings as Record<string, unknown>))) {
      if (TIPOS_FORA_DA_FICHA.has(campo.type)) continue;
      if (vistos.has(campo.key)) continue;
      vistos.add(campo.key);
      out.push(campo);
    }
  }
  return out;
}

/**
 * O conjunto de ferramentas do turno COM a ficha, quando há campo marcado.
 *
 * Decisão do #5456 (item 3): a opção NÃO acrescenta ferramenta de escrita ao
 * agente. O conjunto devolvido é o mesmo `toolIds` — sem campo marcado, a
 * MESMA referência (para o teste provar que o desligado não muda nada); com
 * campo marcado, uma cópia para não deixar ninguém mutar a lista original.
 * Quem enriquece descrição e bloco é a ponte/turno, e só quando a versão
 * publicada já traz `crm_update_lead`.
 */
export function conjuntoComAFichaDaIA(
  toolIds: readonly string[],
  campos: readonly CustomFieldDef[],
): string[] {
  if (campos.length === 0) return toolIds as string[];
  return [...toolIds];
}

function opcoesDoCampo(campo: CustomFieldDef): string {
  if (campo.type !== "select" && campo.type !== "searchable_select") return "";
  const valores = (campo.options ?? []).map((o) => `"${o.value}" (${o.label})`);
  return valores.length > 0 ? ` · opções: ${valores.join(", ")}` : "";
}

/**
 * O pedaço que entra na DESCRIÇÃO de `crm_update_lead` — o campo alvo
 * declarado, no lugar em que o modelo lê a ferramenta.
 *
 * Vazio quando não há campo marcado: a descrição de hoje volta idêntica.
 */
export function descricaoDaFicha(campos: readonly CustomFieldDef[]): string {
  if (campos.length === 0) return "";
  const linhas = campos.map((campo) => {
    const orientacao = campo.ia_preenche_quando?.trim();
    return (
      `- custom_fields["${campo.key}"] — ${campo.label} (${campo.type})${opcoesDoCampo(campo)}` +
      (orientacao ? ` · quando preencher: ${orientacao}` : "")
    );
  });
  return (
    "\n\nESTA FERRAMENTA É A DA FICHA DESTE FUNIL, e o dono do funil marcou campos para a IA preencher:\n" +
    `${linhas.join("\n")}\n` +
    "Quando o cliente informar ou confirmar um destes dados nesta conversa, chame esta ferramenta com " +
    '`custom_fields` no formato {"chave": valor}. `lead_id` é obrigatório: use o id do contexto; não ' +
    "pergunte ao cliente. Também não peça nem informe id de funil ou de etapa: o sistema usa o " +
    "negócio aberto deste contato. Preencha o campo VAZIO; num campo que já tem valor, só corrija " +
    "se o cliente disser outra coisa. O que o cliente não disse, não preencha."
  );
}

/**
 * O bloco do `system` — o GATILHO, em texto de instrução, com os campos e o
 * valor atual de cada um (inclusive os vazios).
 *
 * `valoresAtuais` é o `custom_fields` do negócio aberto do contato, quando o
 * chamador já o tem. Ausente ou `null` = o valor atual NÃO foi lido: o bloco
 * deixa de afirmar se o campo está vazio ou preenchido (a leitura que falhou não
 * vira "VAZIO" e não empurra o modelo a sobrescrever). String vazia quando não
 * há campo marcado.
 */
export function blocoDaFichaNoSistema(
  campos: readonly CustomFieldDef[],
  valoresAtuais?: Record<string, unknown> | null,
): string {
  if (campos.length === 0) return "";
  const conheceValores = valoresAtuais !== undefined && valoresAtuais !== null;
  const atuais = valoresAtuais ?? {};
  const linhas = campos.map((campo) => {
    const bruto = atuais[campo.key];
    const vazio =
      bruto === undefined ||
      bruto === null ||
      (typeof bruto === "string" && bruto.trim() === "") ||
      (Array.isArray(bruto) && bruto.length === 0);
    const orientacao = campo.ia_preenche_quando?.trim();
    const valor = !conheceValores
      ? "valor atual não foi lido — confira no card antes de sobrescrever"
      : vazio
        ? "VAZIO — é este que você preenche"
        : `já preenchido: ${String(bruto)}`;
    return (
      `- \`${campo.key}\` — ${campo.label} (${campo.type})${opcoesDoCampo(campo)} · ${valor}` +
      (orientacao ? ` · orientação do funil: ${orientacao}` : "")
    );
  });
  return [
    "## A ficha do negócio deste contato — campos que VOCÊ preenche",
    "O dono do funil marcou os campos abaixo como seus. Quando o cliente informar ou confirmar um",
    `deles, grave com a ferramenta \`${FERRAMENTA_DA_FICHA}\` (parâmetro \`custom_fields\`) NO MESMO`,
    "turno — não deixe para o fim da conversa e não escreva o dado apenas na anotação do contato.",
    "`lead_id` é obrigatório: use o id do contexto; não pergunte ao cliente. Também não peça id de",
    "funil nem de etapa: o sistema resolve o cartão aberto deste contato. Preencha apenas o que o",
    "cliente informou; num campo já preenchido por uma pessoa da equipe, não sobrescreva. O que o",
    "cliente não disse continua vazio.",
    ...(conheceValores
      ? []
      : [
          "Nesta chamada o valor atual não foi lido: não afirme se o campo está vazio ou preenchido;",
          "confira no card antes de sobrescrever.",
        ]),
    ...linhas,
  ].join("\n");
}

/**
 * Lê os campos marcados dos funis que o agente opera.
 *
 * Nunca derruba o turno: erro de leitura → lista vazia, e o turno sai como hoje
 * (a opção é acréscimo, não pré-requisito). `pipelineIds` vazio significa
 * NENHUM funil, a mesma direção segura de `pickToolsFromMcp`.
 */
export async function carregarCamposDaFichaDoTurno(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<{ settings: unknown }> }> },
  organizationId: string,
  pipelineIds: readonly string[] | null | undefined,
  log?: { warn: (msg: string, fields?: Record<string, unknown>) => void },
): Promise<CustomFieldDef[]> {
  const ids = pipelineIds ?? [];
  if (ids.length === 0) return [];
  try {
    const { rows } = await db.query(
      "select settings from crm_pipelines where organization_id = $1 and id = any($2::uuid[])",
      [organizationId, ids],
    );
    return camposDaFichaQueAIAPreenche((rows ?? []).map((r) => r.settings));
  } catch (err) {
    log?.warn("campos da ficha que a IA preenche — leitura falhou, turno segue sem a opção", {
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/**
 * Lê o `custom_fields` do negócio ABERTO do contato (#5456, item 1) para o
 * bloco da ficha dizer o valor que já existe em vez de afirmar "VAZIO".
 *
 * A escolha de qual negócio é a MESMA régua do turno (`resolveActiveLeadForContact`):
 * só quando há um único aberto roteável; com nenhum ou ambíguo devolve `null` e
 * o bloco deixa de afirmar o estado. Nunca derruba o turno: erro de leitura → `null`
 * com aviso no log.
 */
export async function carregarValoresAtuaisDaFichaDoTurno(
  db: {
    query: (
      sql: string,
      params?: unknown[],
    ) => Promise<{ rows: Array<Record<string, unknown>> }>;
  },
  organizationId: string,
  contactId: string,
  log?: { warn: (msg: string, fields?: Record<string, unknown>) => void },
): Promise<Record<string, unknown> | null> {
  if (!contactId) return null;
  try {
    const { rows } = await db.query(
      "select id, organization_id, pipeline_id, status, last_activity_at, created_at, custom_fields " +
        "from crm_leads where organization_id = $1 and contact_id = $2 and status = 'open' " +
        "order by updated_at desc, id",
      [organizationId, contactId],
    );
    const candidatos = (rows ?? []).map((r) => {
      const status: LeadStatus =
        r.status === "won" ? "won" : r.status === "lost" ? "lost" : "open";
      return {
        id: String(r.id ?? ""),
        organization_id: String(r.organization_id ?? ""),
        pipeline_id: String(r.pipeline_id ?? ""),
        status,
        last_activity_at: typeof r.last_activity_at === "string" ? r.last_activity_at : null,
        created_at: String(r.created_at ?? ""),
        custom_fields: r.custom_fields,
      };
    });
    const roteamento = resolveActiveLeadForContact(candidatos);
    if (!roteamento.routed) return null;
    const escolhido = candidatos.find((r) => r.id === roteamento.leadId);
    const campos = escolhido?.custom_fields;
    if (campos === null || campos === undefined) return {};
    return typeof campos === "object" && !Array.isArray(campos)
      ? (campos as Record<string, unknown>)
      : {};
  } catch (err) {
    log?.warn("valores atuais da ficha — leitura falhou, bloco fica sem afirmar o estado", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
