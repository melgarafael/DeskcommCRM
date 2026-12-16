/**
 * A BUSCA POR PULL DOS LEADS DA META — o "Sincronizar agora" que varre o
 * histórico da página (gap G4).
 *
 * ═══ O QUE ESTA PEÇA FAZ, E POR QUE ═══
 *
 * A porta (`app/api/v1/webhooks/meta-lead-ads/[token]`) é de PUSH: a Meta avisa
 * cada lead no momento em que ele é preenchido, e o lead entra. O que a porta
 * NÃO alcança é o que aconteceu ANTES de a fonte existir — ou de o aviso ter
 * falhado: um formulário publicado há semanas, um token colado depois, uma
 * entrega perdida. É isto que a busca por pull recupera, sob demanda, quando
 * quem administra aperta "Sincronizar agora".
 *
 * A varredura é em TRÊS degraus na Graph API, e cada um é isolado para o teste
 * poder dublá-lo sem rede:
 *
 *   1. `GET /{page_id}/leadgen_forms`  → os formulários que a página publicou;
 *   2. `GET /{form_id}/leads`          → os `leadgen_id` que cada um recebeu;
 *   3. `GET /{leadgen_id}?fields=field_data` → as respostas (nome, telefone, e-mail).
 *
 * O terceiro degrau NÃO é reinventado: é exatamente a chamada que a porta já
 * usa (`buscarRespostasDoLead`, em `respostas-na-meta.ts`). Só existe uma
 * leitura de `field_data` no repo, e a varredura herda a mesma forma
 * `{ name, values }` — dois parsers divergiriam na primeira mudança de contrato
 * da Meta.
 *
 * ═══ O QUE ESTA PEÇA NÃO FAZ ═══
 *
 * **Não escreve no banco.** A escrita fica na rota (e, de lá, em
 * `entradaDoLeadDoFormulario`), que já fecha a CORRIDA pela idempotência de
 * `leadgen_id` (índice único `uniq_crm_leads_org_source_external`). A varredura
 * só DESCOBRE o que a página recebeu e devolve os leads prontos; quem decide se
 * cada um entra é a regra existente. Assim o "Sincronizar agora" nunca duplica
 * um lead que o webhook já entrou: o `leadgen_id` que já está no card é lido
 * como `duplicado` e não reescrito.
 *
 * **Não inventa dado.** Um lead que a plataforma devolva sem respostas é
 * SALTADO, como na porta — e não um card em branco. Quem decide o desfecho é a
 * rota, com o motivo nomeado.
 *
 * **Não decide se pode chamar.** Como a busca da porta, a decisão de varrer é da
 * fonte (de quem administra), e o token já chega em claro: a rota o decifra
 * antes de chamar. Aqui só se lê a plataforma.
 *
 * ═══ POR QUE O TOKEN VAI NO CABEÇALHO ═══
 *
 * Mesma regra da porta: `access_token` na URL é credencial em log de proxy, em
 * `Referer` de erro e em qualquer captura. No `Authorization: Bearer`, ele não
 * entra na URL que o log registra — e este token lê TODOS os leads da página.
 */
import { graphBaseUrl } from "@/lib/channels/meta/graph-base";
import type { RespostaDoFormulario } from "./payload";
import { buscarRespostasDoLead, type PedidoDaBusca } from "./respostas-na-meta";

/** Teto da varredura, por chamada. Exportado para o teste medir sem repeti-lo. */
export const TEMPO_LIMITE_DA_VARREDURA_MS = 15_000;

/**
 * Teto de leads a COMPLETAR por varredura. Descobrir (listar formulários e
 * `leadgen_id`) é barato; completar é que gasta cota (uma chamada por lead).
 * É o número que a rota mostra ("varri 500, podem faltar mais").
 */
export const TETO_PADRAO_DE_LEADS = 500;

/**
 * O que a varredura pode não conseguir. Cada motivo tem o SEU dono na tela:
 * quem opera lê o nome e sabe o que fazer, sem abrir log. O vocabulário é um
 * superconjunto do da busca por lead, porque a varredura tem degraus novos.
 */
export type MotivoDaFalhaNaVarredura =
  /** A fonte não tem token de página. Não é erro: é configuração. */
  | "sem_token_da_pagina"
  /** A plataforma não respondeu dentro do teto. */
  | "tempo_esgotado"
  /** A plataforma recusou (token vencido, permissão, cota, HTTP fora de 2xx). */
  | "recusada_pela_meta"
  /** Respondeu algo que não é JSON, ou JSON ilegível. */
  | "resposta_ilegivel";

/** Um lead que a varredura descobriu e completou, pronto para a porta de escrita. */
export interface LeadDescoberto {
  leadgenId: string;
  /** O formulário de onde veio — a Meta não repete o `form_id` no próprio lead. */
  formId: string;
  /** `created_time` do aviso, em segundos; `null` quando a plataforma omitiu. */
  criadoEm: number | null;
  /** As respostas, na mesma forma `{ campo, valor }` que a porta produz. */
  respostas: RespostaDoFormulario[];
}

/** O que a varredura devolve — sempre um dos dois, nunca uma exceção. */
export type ResultadoDaVarredura =
  | {
      ok: true;
      /** A página respondeu e estes leads novos têm respostas completas. */
      leads: LeadDescoberto[];
      /** Quantos o teto cortou — maior que zero é "podem faltar mais". */
      cortados: number;
      /** A página que foi varrida (o token lê uma só). */
      pageId: string;
    }
  | { ok: false; motivo: MotivoDaFalhaNaVarredura; detalhe?: string };

/**
 * Os passos de DESCOBERTA, isolados para o teste dublá-los sem rede.
 * `listarLeadsDoFormulario` devolve os `leadgen_id` JÁ com `criadoEm`, quando a
 * listagem o traz — a varredura não inventa o instante quando a Meta não o diz.
 */
export interface PassosDaVarredura {
  listarFormularios: (
    pageId: string,
    token: string,
    op: OpcoesDaVarredura,
  ) => Promise<ResultadoDePasso<Array<{ id: string; nome?: string }>>>;
  listarLeadsDoFormulario: (
    formId: string,
    token: string,
    op: OpcoesDaVarredura,
  ) => Promise<ResultadoDePasso<Array<{ leadgenId: string; criadoEm: number | null }>>>;
  // Contrato de UM único passo: a função devolve `Promise<A|B>`. A antiga forma
  // de promessa-union (`Promise<A> | Promise<B>`) era insatisfazível por um
  // `async` comum — a implementação e os dublês de teste só cabiam nela por
  // acidente de inferência, e era o TS2322 do typecheck completo.
  completarLead: (
    pedido: PedidoDaBusca,
    op: OpcoesDaVarredura,
  ) => Promise<{ ok: true; respostas: RespostaDoFormulario[] } | { ok: false }>;
}

/** O resultado de um degrau de descoberta — nomeado, nunca uma exceção. */
export type ResultadoDePasso<T> =
  | { ok: true; itens: T }
  | { ok: false; motivo: MotivoDaFalhaNaVarredura; detalhe?: string };

/** Injeção para o teste. */
export interface OpcoesDaVarredura {
  /** O `fetch` real é o padrão; o teste injeta o dublê. */
  fetchImpl?: typeof fetch;
  tempoLimiteMs?: number;
  /** Teto de leads a completar; o resto fica em `cortados`. */
  tetoDeLeads?: number;
  /** Os `leadgen_id` que a porta já escreveu; a varredura não os completa de novo. */
  jaProcessados?: ReadonlySet<string>;
  /** Os passos de descoberta, para o teste dublá-los sem rede. */
  passos?: Partial<PassosDaVarredura>;
}

/** `created_time` como a Meta o documenta: segundos, ou ausente. */
function criadoEmSegundos(valor: unknown): number | null {
  return typeof valor === "number" && Number.isFinite(valor) && valor > 0
    ? Math.trunc(valor)
    : null;
}

/**
 * A leitura paginada de UMA lista da Graph, com teto de páginas. O token vai no
 * cabeçalho e a `paging.next` volta com ele na query — é reescrita antes de ser
 * seguida, e nunca registrada. Devolve o motivo nomeado, nunca lança.
 */
async function lerListaPaginada<T>(
  op: OpcoesDaVarredura,
  caminho: string,
  campos: Record<string, string>,
  token: string,
): Promise<ResultadoDePasso<T[]>> {
  const buscar = op.fetchImpl ?? fetch;
  const limite = op.tempoLimiteMs ?? TEMPO_LIMITE_DA_VARREDURA_MS;

  const parametros = new URLSearchParams({ limit: "50" });
  for (const [chave, valor] of Object.entries(campos)) parametros.set(chave, valor);
  let url: string | null = `${graphBaseUrl()}/${caminho}?${parametros.toString()}`;
  const acumulado: T[] = [];

  while (url !== null && acumulado.length <= 2_000) {
    let resposta: Response;
    try {
      resposta = await buscar(url, {
        method: "GET",
        headers: { authorization: `Bearer ${token.trim()}`, accept: "application/json" },
        signal: AbortSignal.timeout(limite),
        cache: "no-store",
      });
    } catch (erro) {
      const nome = erro instanceof Error ? erro.name : "";
      // `AbortSignal.timeout` estoura `TimeoutError`; abort externo vem `AbortError`.
      if (nome === "TimeoutError" || nome === "AbortError") {
        return { ok: false, motivo: "tempo_esgotado", detalhe: `${limite}ms` };
      }
      return { ok: false, motivo: "recusada_pela_meta", detalhe: "falha_de_rede" };
    }

    if (!resposta.ok) {
      return { ok: false, motivo: "recusada_pela_meta", detalhe: `http_${resposta.status}` };
    }

    let corpo: { data?: unknown; paging?: { next?: string } };
    try {
      corpo = (await resposta.json()) as { data?: unknown; paging?: { next?: string } };
    } catch {
      return { ok: false, motivo: "resposta_ilegivel", detalhe: "json_invalido" };
    }
    if (!Array.isArray(corpo.data)) {
      return { ok: false, motivo: "resposta_ilegivel", detalhe: "sem_data" };
    }
    acumulado.push(...(corpo.data as T[]));
    url = corpo.paging?.next ?? null;
  }
  return { ok: true, itens: acumulado };
}

/**
 * Os passos PADRÃO, que falam com a Graph. O teste os substitui via
 * `opcoes.passos`; a produção usa estes.
 */
const PASSOS_PADRAO: PassosDaVarredura = {
  async listarFormularios(pageId, token, op) {
    const lido = await lerListaPaginada<{ id?: unknown; name?: unknown }>(
      op,
      `${encodeURIComponent(pageId)}/leadgen_forms`,
      { fields: "id,name" },
      token,
    );
    if (!lido.ok) return lido;
    const formularios = lido.itens
      .map((f) => ({ id: typeof f.id === "string" ? f.id : "", nome: typeof f.name === "string" ? f.name : undefined }))
      .filter((f): f is { id: string; nome: string | undefined } => f.id !== "");
    return { ok: true, itens: formularios };
  },

  async listarLeadsDoFormulario(formId, token, op) {
    const lido = await lerListaPaginada<{ id?: unknown; created_time?: unknown }>(
      op,
      `${encodeURIComponent(formId)}/leads`,
      { fields: "id,created_time" },
      token,
    );
    if (!lido.ok) return lido;
    const leads = lido.itens
      .map((l) => ({ leadgenId: typeof l.id === "string" ? l.id : "", criadoEm: criadoEmSegundos(l.created_time) }))
      .filter((l): l is { leadgenId: string; criadoEm: number | null } => l.leadgenId !== "");
    return { ok: true, itens: leads };
  },

  // O terceiro degrau é a MESMA chamada da porta — nunca diverge. O retorno
  // anotado é o contrato exato do passo (`Promise<A|B>`), e é o que antes o
  // `as const` da ramada de falha quebrava (TS2322 no typecheck completo).
  async completarLead(
    pedido: PedidoDaBusca,
    op: OpcoesDaVarredura,
  ): Promise<{ ok: true; respostas: RespostaDoFormulario[] } | { ok: false }> {
    const r = await buscarRespostasDoLead(pedido, { fetchImpl: op.fetchImpl, tempoLimiteMs: op.tempoLimiteMs });
    if (!r.ok) return { ok: false };
    return { ok: true, respostas: r.respostas };
  },
};

/**
 * Varrer a página: descobrir os formulários, os leads de cada um, e completar as
 * respostas dos que a porta ainda não escreveu.
 *
 * Nunca lança: falha de rede ou recusa da plataforma é o `{ ok: false }` com o
 * motivo nomeado, para a rota responder com o desfecho que a tela mostra. O teto
 * (`tetoDeLeads`) corta quantos leads NOVOS a varredura completa — descobrir é
 * barato, completar é que gasta cota.
 */
export async function varrerLeadsDaMeta(
  pedido: { pageId: string; token: string },
  opcoes: OpcoesDaVarredura = {},
): Promise<ResultadoDaVarredura> {
  const token = pedido.token.trim();
  if (token === "") return { ok: false, motivo: "sem_token_da_pagina" };
  if (pedido.pageId.trim() === "") return { ok: false, motivo: "resposta_ilegivel", detalhe: "sem_pagina" };

  const passos: PassosDaVarredura = {
    listarFormularios: opcoes.passos?.listarFormularios ?? PASSOS_PADRAO.listarFormularios,
    listarLeadsDoFormulario: opcoes.passos?.listarLeadsDoFormulario ?? PASSOS_PADRAO.listarLeadsDoFormulario,
    completarLead: opcoes.passos?.completarLead ?? PASSOS_PADRAO.completarLead,
  };

  const formularios = await passos.listarFormularios(pedido.pageId, token, opcoes);
  if (!formularios.ok) return { ok: false, motivo: formularios.motivo, detalhe: formularios.detalhe };

  // A página existe e responde, mas não publicou formulário: não é falha, é
  // "não há o que sincronizar". A tela mostra isto, e não um erro.
  if (formularios.itens.length === 0) {
    return { ok: true, leads: [], cortados: 0, pageId: pedido.pageId };
  }

  const teto = opcoes.tetoDeLeads ?? TETO_PADRAO_DE_LEADS;
  const jaProcessados = opcoes.jaProcessados ?? new Set<string>();
  const leads: LeadDescoberto[] = [];
  let cortados = 0;

  for (const form of formularios.itens) {
    const daLista = await passos.listarLeadsDoFormulario(form.id, token, opcoes);
    if (!daLista.ok) return { ok: false, motivo: daLista.motivo, detalhe: daLista.detalhe };

    for (const leadDoForm of daLista.itens) {
      if (jaProcessados.has(leadDoForm.leadgenId)) continue;

      // O teto corta a COMPLETAR, não a descobrir. Descobrir o resto é quase
      // grátis; completar é uma chamada de cota cada.
      if (leads.length + cortados >= teto) {
        cortados += 1;
        continue;
      }

      const completado = await passos.completarLead({ leadgenId: leadDoForm.leadgenId, token }, opcoes);
      // Um lead sem respostas NÃO vira card branco — a mesma regra da porta. A
      // varredura o salta e segue; quem decide o desfecho é a rota.
      if (!completado.ok) continue;

      leads.push({
        leadgenId: leadDoForm.leadgenId,
        formId: form.id,
        criadoEm: leadDoForm.criadoEm,
        respostas: completado.respostas,
      });
    }
    // Não vale gastar cota em formulários seguintes quando o teto já cortou
    // leads do atual.
    if (cortados > 0) break;
  }

  return { ok: true, leads, cortados, pageId: pedido.pageId };
}
