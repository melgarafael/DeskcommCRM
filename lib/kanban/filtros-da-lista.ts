import { z } from "zod";

import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import {
  MAXIMO_DE_ETIQUETAS_NO_FILTRO,
  type ModoDeEtiqueta,
  marcadoresEscolhidos,
} from "@/lib/inbox/marcador-da-conversa";
import { AGENT_OWNER_PREFIX, type LeadFilters, marcadoresDoFiltro } from "@/lib/kanban/filters";

/**
 * OS FILTROS QUE A ABA LISTA APLICA NA CONSULTA (#3172, fatia 2; #6412, item 3).
 *
 * ─── Por que a Lista filtra antes da paginação ──────────────────────────────
 *
 * O quadro lê o funil inteiro e filtra em memória. A Lista lê UMA página do
 * banco (`GET …/pipelines/[id]/leads`), e filtrar a página depois que ela chega
 * mente: com `Responsável: Ana` e 50 negócios na página 1, sobram os 3 da Ana que
 * caíram nela — e os outros 40 dela, nas páginas seguintes, somem. O filtro
 * tem de valer na CONSULTA, antes do recorte da página.
 *
 * A Lista leva os mesmos filtros da barra do quadro:
 *
 *   * `owner` — o MESMO valor da barra e da URL: uuid de pessoa, `agent:<uuid>`
 *     de agente, ou `unassigned` (sem dono NENHUM — negócio com agente tem dono,
 *     como no quadro);
 *   * `status` — `open`, `won` ou `lost`;
 *   * `q` (busca), `tag`/`modo` (três caixas e E/OU), `overdue`/`hoje` (o "hoje"
 *     de quem olha), `motivo` e `categoria` da perda.
 */

export interface FiltrosDaLista {
  /** uuid de pessoa | `agent:<uuid>` | `unassigned`. Ausente = de todos. */
  owner?: string;
  /** Ausente = todos (menos arquivado, que a rota nunca lista). */
  status?: "open" | "won" | "lost";
  search?: string;
  tag?: string[];
  tagMode?: ModoDeEtiqueta;
  overdueOnly?: boolean;
  hoje?: string;
  lostReason?: string;
  lostCategory?: string;
  lead?: string;
}

/** O recorte da barra que a Lista aplica. "Todos" vira ausência, não valor. */
export function filtrosDaLista(f: LeadFilters, hoje?: string): FiltrosDaLista {
  const out: FiltrosDaLista = {};
  if (f.owner && f.owner !== "any") out.owner = f.owner;
  if (f.status && f.status !== "all") out.status = f.status;
  const search = f.search?.trim();
  if (search) out.search = search;
  const tags = marcadoresDoFiltro(f.tag);
  if (tags.length > 0) {
    out.tag = tags;
    if (tags.length > 1 && f.tagMode === "ou") out.tagMode = "ou";
  }
  if (f.overdueOnly) {
    out.overdueOnly = true;
    out.hoje = hoje ?? diaDeHojeLocal();
  }
  if (f.lostReason?.trim()) out.lostReason = f.lostReason;
  const lostCategory = f.lostCategory?.trim();
  if (lostCategory) out.lostCategory = lostCategory;
  return out;
}

/**
 * A query string dos filtros, em ORDEM FIXA (`owner`, `status`, `q`, `tag`,
 * `modo`, `overdue`, `hoje`, `motivo`, `categoria`, `lead`).
 *
 * É também a identidade do filtro na chave de cache da página: a mesma escolha
 * tem de dar a mesma string, senão o cache guardaria a mesma página duas vezes.
 */
export function paramsDosFiltrosDaLista(f: FiltrosDaLista): string {
  const p = new URLSearchParams();
  if (f.owner) p.set("owner", f.owner);
  if (f.status) p.set("status", f.status);
  const search = f.search?.trim();
  if (search) p.set("q", search);
  const tags = marcadoresDoFiltro(f.tag);
  for (const marcador of tags) p.append("tag", marcador);
  if (tags.length > 1 && f.tagMode === "ou") p.set("modo", "ou");
  if (f.overdueOnly) {
    p.set("overdue", "1");
    if (f.hoje) p.set("hoje", f.hoje);
  }
  if (f.lostReason?.trim()) p.set("motivo", f.lostReason);
  const lostCategory = f.lostCategory?.trim();
  if (lostCategory) p.set("categoria", lostCategory);
  if (f.lead) p.set("lead", f.lead);
  return p.toString();
}

export function filtrosDaListaParaQuadro(f: FiltrosDaLista): LeadFilters {
  return {
    owner: f.owner,
    status: f.status ?? "all",
    search: f.search,
    tag: f.tag,
    tagMode: f.tagMode,
    overdueOnly: f.overdueOnly,
    lostReason: f.lostReason,
    lostCategory: f.lostCategory,
  };
}

/**
 * De QUEM é, em coluna do banco. Mesma regra do `applyFilters` do quadro:
 * pessoa casa `owner_user_id`, agente casa `owner_agent_id`, e "sem responsável"
 * é as DUAS nulas.
 */
export type DonoDoFiltro =
  | { coluna: "owner_user_id" | "owner_agent_id"; id: string }
  | "ninguem";

export function donoDoFiltro(owner: string): DonoDoFiltro {
  if (owner === "unassigned") return "ninguem";
  if (owner.startsWith(AGENT_OWNER_PREFIX)) {
    return { coluna: "owner_agent_id", id: owner.slice(AGENT_OWNER_PREFIX.length) };
  }
  return { coluna: "owner_user_id", id: owner };
}

const uuid = z.string().uuid();

function dataIsoValida(valor: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  const [ano, mes, dia] = valor.split("-").map(Number);
  const data = new Date(Date.UTC(ano!, mes! - 1, dia!));
  return (
    data.getUTCFullYear() === ano &&
    data.getUTCMonth() === mes! - 1 &&
    data.getUTCDate() === dia
  );
}

export type CampoDeFiltroDaLista =
  | "owner"
  | "status"
  | "q"
  | "tag"
  | "modo"
  | "overdue"
  | "hoje"
  | "motivo"
  | "categoria";

/**
 * O lado da ROTA: lê os filtros da barra da URL.
 *
 * Valor desconhecido é ERRO (422), e não "sem filtro": responder o funil inteiro
 * a um `owner=` que não se entendeu é a lista parecer filtrada sem estar. `any` e
 * `all` são o "todos" que a barra já escreve, e valem ausência.
 */
export function lerFiltrosDaLista(
  sp: URLSearchParams,
): { ok: true; filtros: FiltrosDaLista } | { ok: false; campo: CampoDeFiltroDaLista } {
  const filtros: FiltrosDaLista = {};

  const owner = sp.get("owner")?.trim();
  if (owner && owner !== "any") {
    const agente = owner.startsWith(AGENT_OWNER_PREFIX)
      ? owner.slice(AGENT_OWNER_PREFIX.length)
      : null;
    const valido =
      owner === "unassigned" ||
      (agente !== null ? uuid.safeParse(agente).success : uuid.safeParse(owner).success);
    if (!valido) return { ok: false, campo: "owner" };
    filtros.owner = owner;
  }

  const status = sp.get("status")?.trim();
  if (status && status !== "all") {
    if (status !== "open" && status !== "won" && status !== "lost") {
      return { ok: false, campo: "status" };
    }
    filtros.status = status;
  }

  const q = sp.get("q")?.trim();
  if (q) filtros.search = q;

  const tags = marcadoresEscolhidos(sp.getAll("tag"));
  if (tags.length > MAXIMO_DE_ETIQUETAS_NO_FILTRO) {
    return { ok: false, campo: "tag" };
  }
  if (tags.length > 0) filtros.tag = tags;

  const modo = sp.get("modo")?.trim();
  if (modo) {
    if (modo !== "e" && modo !== "ou") return { ok: false, campo: "modo" };
    if (modo === "ou" && tags.length > 1) filtros.tagMode = "ou";
  }

  const overdue = sp.get("overdue")?.trim();
  if (overdue) {
    if (overdue !== "1" && overdue !== "0" && overdue !== "false") {
      return { ok: false, campo: "overdue" };
    }
    if (overdue === "1") filtros.overdueOnly = true;
  }

  const hoje = sp.get("hoje")?.trim();
  if (hoje) {
    if (!dataIsoValida(hoje)) return { ok: false, campo: "hoje" };
    if (filtros.overdueOnly) filtros.hoje = hoje;
  }

  const motivo = sp.get("motivo");
  if (motivo && motivo.trim()) filtros.lostReason = motivo;

  const categoria = sp.get("categoria")?.trim();
  if (categoria) filtros.lostCategory = categoria;

  const lead = sp.get("lead");
  if (lead && uuid.safeParse(lead).success) filtros.lead = lead;

  return { ok: true, filtros };
}
