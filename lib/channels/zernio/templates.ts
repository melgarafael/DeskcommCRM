/**
 * Gestão das definições aprovadas pelo canal intermediado — criar, editar,
 * apagar, listar.
 *
 * ─── Por que isto existe, e por que não é "portar o que a Meta já faz" ──────
 *
 * O repo hoje só ESPELHA templates (`../meta/template-sync.ts` diz, em letra
 * grande, "não cria, não edita e não é dono de nada"). Para criar um, o
 * operador tem que sair do CRM e entrar no painel da plataforma. Este módulo é
 * a metade que faltava — e a `ChannelTemplateOps` é neutra de propósito, para
 * que o canal oficial possa ganhar a mesma coisa sem uma segunda interface.
 *
 * ─── A confusão que vale evitar ─────────────────────────────────────────────
 *
 * As definições NÃO vivem no intermediário: vivem na MESMA WABA da Meta. O
 * intermediário é outra porta para o mesmo armário — medido na conta real, cuja
 * `wabaId` é a mesma que a do canal oficial. Consequência prática: um template
 * criado por aqui aparece no painel da Meta, entra na fila de revisão DELA, e o
 * espelho local (`meta_templates`) continua sendo o espelho certo. Tratar isto
 * como um segundo catálogo criaria duas fontes da verdade para a mesma linha.
 *
 * ─── Formato ────────────────────────────────────────────────────────────────
 *
 * `components` viaja CRU na LEITURA — é a entrada de `deriveTemplateContract`, e
 * normalizá-lo criaria o "derivado guardado" que a fase do contract_hash existe
 * para eliminar. Na ESCRITA há uma única exceção, medida contra a API e
 * documentada em `paraEscrita`: os discriminadores em minúscula.
 *
 * ─── API v2 (11/12/2026) ────────────────────────────────────────────────────
 *
 * `/v2/channels/whatsapp/{accountId}/templates`: a conta vai no CAMINHO (na v1
 * ia na consulta e no corpo), a lista vem em páginas, e editar/apagar é pelo id
 * da Meta de cada variante de idioma, não pelo nome — por isso `idDaVariante`.
 */
import type {
  ChannelTemplate,
  ChannelTemplateDraft,
  ChannelTemplateOps,
  ChannelTenantScope,
} from "../types";

import { chamarV2, detalheDoErro, marcaDaPlataforma, proximoCursor, type PaginaDaV2 } from "./api-v2";
import { resolveZernioCreds } from "./credentials";
import { createAdminClient } from "@/lib/supabase/admin";

/** A forma que a API devolve, traduzida para o vocabulário neutro. */
interface RawTemplate {
  /** O id da Meta desta variante de idioma (v2). */
  id?: string;
  name?: string;
  language?: string;
  status?: string;
  category?: string | null;
  components?: unknown[];
  rejected_reason?: string | null;
  rejectedReason?: string | null;
  parameter_format?: string | null;
  parameterFormat?: string | null;
}

function toNeutral(t: RawTemplate): ChannelTemplate {
  return {
    name: t.name ?? "",
    language: t.language ?? "",
    // Vocabulário ABERTO: a plataforma cria estado novo sem avisar, e um
    // `as const` aqui viraria erro de runtime no dia em que ela inventar um.
    status: t.status ?? "UNKNOWN",
    category: t.category ?? null,
    components: Array.isArray(t.components) ? t.components : [],
    rejectedReason: t.rejected_reason ?? t.rejectedReason ?? null,
    // A v2 escreve em minúscula (`named`); o contrato compara com `NAMED`.
    parameterFormat: (t.parameter_format ?? t.parameterFormat ?? null)?.toUpperCase() ?? null,
  };
}

/**
 * A assimetria medida na API: ela DEVOLVE `type` em maiúscula (`"BODY"`) e só
 * ACEITA em minúscula na escrita —
 *
 *   400 Invalid discriminator value. Expected 'header' | 'body' | 'footer' | …
 *
 * Sem normalizar, o ciclo natural (ler um template, editar o texto, gravar de
 * volta) falha SEMPRE, porque o que saiu da leitura não entra na escrita. É o
 * tipo de defeito que teste com mock nunca encontra: o mock devolve o que quem
 * o escreveu imaginou.
 *
 * Normaliza só a chave `type` e só no nível que a API discrimina — o resto de
 * `components` continua viajando cru, porque é a entrada de quem deriva o
 * contrato e mexer nele criaria o "derivado guardado" que a fase do
 * contract_hash existe para eliminar.
 */
function paraEscrita(components: unknown[]): unknown[] {
  return components.map((c) => {
    if (!c || typeof c !== "object") return c;
    const obj = c as Record<string, unknown>;
    const normalizado: Record<string, unknown> = typeof obj.type === "string" ? { ...obj, type: obj.type.toLowerCase() } : obj;
    // A v2 discrimina também o `format` do cabeçalho (`'text' | 'image' | …`), e a
    // tela o escreve em maiúscula como a plataforma devolve (`IMAGE`).
    if (typeof normalizado.format === "string") normalizado.format = normalizado.format.toLowerCase();
    // O botão tem o MESMO discriminador, um nível abaixo: `QUICK_REPLY` volta
    // `400 Invalid discriminator value. Expected 'quick_reply' | 'url' | …`.
    // Medido em 02/10/2026 criando um modelo com botões pela mesma função da
    // tela (`montarComponents`, que escreve o tipo em maiúscula).
    return Array.isArray(normalizado.buttons)
      ? { ...normalizado, buttons: normalizado.buttons.map(botaoParaEscrita) }
      : normalizado;
  });
}

function botaoParaEscrita(b: unknown): unknown {
  if (!b || typeof b !== "object") return b;
  const obj = b as Record<string, unknown>;
  return typeof obj.type === "string" ? { ...obj, type: obj.type.toLowerCase() } : obj;
}

/** Organização + conta: as DUAS pontas que identificam uma sessão (issue #236). */
type EscopoDaConta = ChannelTenantScope & { sessionRef: string };

/**
 * A conta é buscada DENTRO da organização: `zernio_account_id` é identificador
 * do provider e não é único por si só — ver o cabeçalho de `./credentials`
 * (issue #236).
 */
async function creds(escopo: EscopoDaConta) {
  const c = await resolveZernioCreds(createAdminClient(), {
    organizationId: escopo.organizationId,
    accountId: escopo.sessionRef,
  });
  if (!c) throw new Error("zernio_not_configured: sem credencial para esta conta.");
  return c;
}

/** Teto de páginas da lista: 100 por página, 2.000 variantes — muito além de qualquer WABA real. */
const PAGINAS_DA_LISTA = 20;

/**
 * Chamada autenticada, com o erro da plataforma preservado.
 *
 * O `code` entra na mensagem quando existe: é ele que distingue "nome já
 * usado" de "categoria inválida" de "WABA não elegível". Sem propagá-lo, a
 * tela mostra "falhou ao criar" e o operador não tem o que corrigir.
 */
async function call<T>(
  escopo: EscopoDaConta,
  caminho: (accountId: string) => string,
  init: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    body?: unknown;
    query?: Record<string, string | undefined>;
    idempotente?: boolean;
  },
): Promise<T> {
  const c = await creds(escopo);
  const r = await chamarV2<T>(c, init.method, caminho(encodeURIComponent(c.accountId)), {
    corpo: init.body,
    consulta: init.query,
    idempotente: init.idempotente,
  });
  if (!r.ok) {
    throw new Error(
      `zernio_template_failed: ${r.status} ${detalheDoErro(r.erro, r.statusText)}${marcaDaPlataforma(r.erro)}`.trim(),
    );
  }
  return (r.json ?? {}) as T;
}

const base = (accountId: string) => `/channels/whatsapp/${accountId}/templates`;

/** Todas as variantes, página a página (filtradas por nome/idioma quando dados). */
async function listar(escopo: EscopoDaConta, filtro: { name?: string; language?: string } = {}): Promise<RawTemplate[]> {
  const todas: RawTemplate[] = [];
  let cursor: string | undefined;
  for (let pagina = 0; pagina < PAGINAS_DA_LISTA; pagina++) {
    const j = await call<PaginaDaV2<RawTemplate>>(escopo, base, {
      method: "GET",
      query: { limit: "100", cursor, name: filtro.name, language: filtro.language },
    });
    todas.push(...(Array.isArray(j.data) ? j.data : []));
    const proximo = proximoCursor(j);
    if (!proximo) break;
    cursor = proximo;
  }
  return todas;
}

/**
 * O id da Meta da variante `name` + `language` — a v2 edita e apaga por ele.
 * Sem a variante, a recusa diz o mesmo que a plataforma diria (404).
 */
async function idDaVariante(escopo: EscopoDaConta, name: string, language: string): Promise<string> {
  const variante = (await listar(escopo, { name, language })).find(
    (t) => t.name === name && t.language === language && typeof t.id === "string" && t.id !== "",
  );
  if (!variante?.id) {
    throw new Error(`zernio_template_failed: 404 template_not_found: ${name} (${language}) não existe nesta conta`);
  }
  return variante.id;
}

export const zernioTemplateOps: ChannelTemplateOps = {
  async list({ organizationId, sessionRef }): Promise<ChannelTemplate[]> {
    return (await listar({ organizationId, sessionRef })).map(toNeutral);
  },

  async create({ organizationId, sessionRef, draft }): Promise<ChannelTemplate> {
    // O nome é validado pela plataforma (`^[a-z][a-z0-9_]*$`) e a recusa vem
    // com código. Não duplicamos a regra aqui: regra copiada é regra que
    // envelhece separado da fonte, e o custo de descobrir tarde é um erro
    // claro em vez de um erro nosso, inventado.
    const j = await call<RawTemplate>({ organizationId, sessionRef }, base, {
      method: "POST",
      idempotente: true,
      body: {
        name: draft.name,
        category: draft.category,
        language: draft.language,
        components: paraEscrita(draft.components),
        // A v2 aceita `positional` | `named`, em minúscula.
        ...(draft.parameterFormat ? { parameterFormat: draft.parameterFormat.toLowerCase() } : {}),
      },
    });
    return toNeutral(j);
  },

  /**
   * Medido na plataforma: um template recém-criado está `PENDING` e **não pode
   * ser editado** —
   *
   *   400 Message templates can only be edited if they have been rejected.
   *
   * A regra é da Meta, não do intermediário, e por isso NÃO é replicada aqui:
   * checar `status` antes de chamar significaria adivinhar uma regra que muda
   * sem avisar, e negar uma edição que a plataforma teria aceito. O erro sobe
   * com o texto dela, que é o que diz ao operador o que fazer.
   *
   * A v2 não muda a CATEGORIA de um modelo existente ("name, language and
   * category cannot change"). Pedir isso falha aqui, com o motivo, em vez de
   * mandar um campo que ela recusaria como desconhecido.
   */
  async update({ organizationId, sessionRef, name, language, patch }): Promise<ChannelTemplate> {
    if (patch.category) {
      throw new Error("zernio_template_failed: 400 category_immutable: a categoria de um modelo existente não muda");
    }
    const escopo = { organizationId, sessionRef };
    // Pelo id da variante: editar pelo id nunca edita a variante errada.
    const id = await idDaVariante(escopo, name, language);
    const j = await call<RawTemplate>(escopo, (conta) => `${base(conta)}/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: { ...(patch.components ? { components: paraEscrita(patch.components) } : {}) },
    });
    return toNeutral({ name, language, ...j });
  },

  async remove({ organizationId, sessionRef, name, language }): Promise<void> {
    const escopo = { organizationId, sessionRef };
    // Pelo id da variante, que é UM idioma: apagar pelo nome sem idioma apagaria
    // todas as variantes — e a assinatura obriga o chamador a escolher.
    const id = await idDaVariante(escopo, name, language);
    await call<unknown>(escopo, (conta) => `${base(conta)}/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
};

export type { ChannelTemplate, ChannelTemplateDraft };
