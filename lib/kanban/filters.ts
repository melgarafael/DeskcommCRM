import type { Lead } from "@/lib/types/leads";
import type { CustomFieldDef } from "@/lib/schemas/settings";
import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import { escopoDoCampo } from "@/lib/leads/campos-do-funil";
import { SEM_CATEGORIA } from "@/lib/leads/motivos-de-perda-do-funil";
import { termoSemAcento } from "@/lib/inbox/termo-de-busca";
import { cardTemMarcador, cardTemTodasNaMesmaCaixa } from "@/lib/kanban/marcadores-do-card";
import {
  type ModoDeEtiqueta,
  marcadoresEscolhidos,
  modoDeEtiqueta,
} from "@/lib/inbox/marcador-da-conversa";

/**
 * Prefixo que marca um dono AGENTE no filtro (0070). O param de URL continua
 * sendo `owner=` — humano é o uuid puro, agente é `agent:<uuid>`, e o board
 * não precisa de dois seletores para a mesma pergunta ("de quem é isto?").
 */
export const AGENT_OWNER_PREFIX = "agent:";

export function agentOwnerFilter(agentId: string): string {
  return `${AGENT_OWNER_PREFIX}${agentId}`;
}

export function parseAgentOwnerFilter(value: string | undefined): string | null {
  if (!value?.startsWith(AGENT_OWNER_PREFIX)) return null;
  return value.slice(AGENT_OWNER_PREFIX.length) || null;
}

export interface LeadFilters {
  /** userId | `agent:<uuid>` | "any" | "unassigned" */
  owner?: string | "any" | "unassigned";
  status?: "all" | "open" | "won" | "lost";
  /**
   * A etiqueta escolhida, ou VÁRIAS (#1274).
   *
   * `string` continua aceito porque é o que o `filtersFromParams` entrega num
   * link salvo e o que qualquer chamada antiga manda. As DUAS formas passam pelo
   * MESMO normalizador (`marcadoresDoFiltro`), então "uma" nunca tem dois
   * sentidos — nem entre uma versão antiga do link e a de hoje.
   */
  tag?: string | readonly string[];
  /** E ou OU entre as etiquetas escolhidas (#1274). `e` é o padrão. */
  tagMode?: ModoDeEtiqueta;
  search?: string;
  /**
   * Limite de valor mínimo/máximo, em centavos (#1531).
   *
   * ⚠️ NÃO É COMPARÁVEL SOZINHO: ver `valueCurrency`. Guardar centavos sem
   * dizer a moeda é guardar metade da pergunta.
   */
  valueCentsMin?: number | null;
  valueCentsMax?: number | null;
  /**
   * A MOEDA EM QUE OS LIMITES DE VALOR FORAM ESCRITOS (#1531).
   *
   * Quem monta o filtro coloca aqui a da organização — é o padrão do issue.
   * Só dentro dela os centavos se comparam: `valueCentsMin` de 1.000,00 em real
   * não é pergunta nenhuma para um negócio de 5.000,00 € — responder exigiria
   * converter, e converter é o que a issue proíbe (o valor real só se conhece
   * no pagamento).
   *
   * Lead SEM moeda declarada (`currency` nulo, dado anterior à coluna) nasceu
   * na moeda da organização — e é nela que o limite nasce por padrão —, então
   * ele é comparável. Sem `valueCurrency`, nenhum lead é: o limite não responde
   * "fora do intervalo", ele não sabe nem qual é a pergunta.
   */
  valueCurrency?: string | null;
  overdueOnly?: boolean;
  /** O `lost_reason` exato do card — filtro de perda (issue #1537). */
  lostReason?: string;
  /** A categoria do motivo de perda (issue #1537), resolvida no funil. */
  lostCategory?: string;
}

/**
 * A lista de marcadores do filtro, sem vazio e sem repetido.
 *
 * Mora AQUI e não no `FilterBar` por uma razão que já custou defeito duas vezes
 * neste arquivo: quem MONTA o filtro e quem o APLICA precisam responder a mesma
 * pergunta. Com a regra escrita duas vezes, o seletor oferece uma combinação que
 * a lista nunca casa — sem erro, sem sintoma, só um filtro que devolve vazio.
 */
export function marcadoresDoFiltro(tag: LeadFilters["tag"]): string[] {
  if (tag == null) return [];
  const crus = typeof tag === "string" ? [tag] : tag;
  return marcadoresEscolhidos(crus);
}

/** A cor/ponto que o gatilho mostra: a primeira escolhida, ou nada. */
export function primeiroMarcador(tag: LeadFilters["tag"]): string | undefined {
  return marcadoresDoFiltro(tag)[0];
}

/**
 * Serializa/deserializa os filtros do board em query params (deep-linkável).
 * Só os controles expostos na FilterBar: owner, status, tag, busca, atrasados.
 *
 * ⚠️ `getAll` no `tag` (#1274): a repetição na URL (`?tag=vip&tag=orçamento`) é o
 * que faz o link do funil com duas etiquetas sobreviver a um F5 e a um link
 * colado no chat. Um `get` leria a primeira e o deep-link mentiria sem aviso.
 * O `modo` só sai quando é `ou` — `e` é o padrão, e um `?tag=vip` de hoje não
 * ganha um `&modo=e` colado nele.
 */
export function filtersFromParams(
  sp: { get(key: string): string | null; getAll?: (key: string) => string[] },
): LeadFilters {
  const owner = sp.get("owner");
  const status = sp.get("status");
  // `getAll` não existe no tipo mínimo desta assinatura (o chamador real passa um
  // `URLSearchParams`), e o fallback de uma lista mantém o deep-link legível
  // quando um objeto de busca minimalista é passado em teste.
  const tags = typeof sp.getAll === "function" ? sp.getAll("tag") : [];
  const tag = tags.length > 0 ? tags : sp.get("tag") ?? undefined;
  const search = sp.get("q");
  const modo = sp.get("modo") ?? undefined;
  return {
    owner: owner ?? undefined,
    status:
      status === "open" || status === "won" || status === "lost" || status === "all"
        ? status
        : "all",
    tag: tag ?? undefined,
    // Um `modo` fora dos dois vira `e`, e não erro: a URL é deep-link e não
    // resposta de API. O `z.enum` do servidor recusa (422) porque ali o
    // integrador precisa corrigir; aqui a tela não pode quebrar por um parâmetro
    // colado à mão.
    ...(modoDeEtiqueta(modo) ? { tagMode: modoDeEtiqueta(modo) } : {}),
    search: search ?? undefined,
    overdueOnly: sp.get("overdue") === "1" || undefined,
    lostReason: sp.get("motivo") ?? undefined,
    lostCategory: sp.get("categoria") ?? undefined,
  };
}

export function filtersToParams(f: LeadFilters): string {
  const p = new URLSearchParams();
  if (f.owner && f.owner !== "any") p.set("owner", f.owner);
  if (f.status && f.status !== "all") p.set("status", f.status);
  // `append`, e não `set`: o último venceria, e o filtro de duas etiquetas
  // viraria uma só — a tela mostraria duas escolhidas filtrando por uma.
  for (const marcador of marcadoresDoFiltro(f.tag)) p.append("tag", marcador);
  if (f.tagMode === "ou") p.set("modo", "ou");
  if (f.search?.trim()) p.set("q", f.search.trim());
  if (f.overdueOnly) p.set("overdue", "1");
  if (f.lostReason) p.set("motivo", f.lostReason);
  if (f.lostCategory) p.set("categoria", f.lostCategory);
  return p.toString();
}

/**
 * `contexto` é o que a tela sabe e o lead não: a categoria NÃO é coluna, ela
 * sai do `settings.lost_reasons` do funil (`lib/leads/motivos-de-perda-do-funil.ts`).
 * Sem contexto, filtrar por categoria não acha nada — que é o comportamento
 * honesto: sem configuração não há o que agrupar.
 */
export interface ContextoDosFiltros {
  categoriaDo?: (motivo: string) => string | undefined;
  /**
   * As definições de campo do funil (`settings.fields`), para a busca incluir
   * os campos de texto do negócio (#6412, fatia 1). Opcional: quem não passa
   * continua com a busca de antes — sem configuração não há tipo nem rótulo
   * para consultar.
   */
  camposDoFunil?: readonly CustomFieldDef[];
  hoje?: string;
}

/**
 * Os textos dos campos do funil que entram na busca (#6412, fatia 1), um por
 * valor: separados, para a comparação por dígitos olhar campo a campo.
 *
 * Só os campos do NEGÓCIO, e só os tipos de texto: `text`/`textarea` pelo valor
 * gravado, `select`/`multiselect` pelo RÓTULO das opções cujo `value` casa com
 * o guardado (o card mostra o rótulo, não a chave interna). Número, data,
 * arquivo e qualquer outro tipo continuam fora.
 */
function textoDosCamposDoFunil(
  customFields: Record<string, unknown> | null | undefined,
  campos: readonly CustomFieldDef[] | undefined,
): string[] {
  if (!customFields || !campos || campos.length === 0) return [];
  const partes: string[] = [];
  for (const campo of campos) {
    if (escopoDoCampo(campo) !== "negocio") continue;
    const valor = customFields[campo.key];
    if (valor == null) continue;

    if (campo.type === "text" || campo.type === "textarea") {
      if (typeof valor === "string") partes.push(valor);
      continue;
    }
    if (campo.type !== "select" && campo.type !== "multiselect") continue;

    const guardados: unknown[] =
      campo.type === "multiselect" && Array.isArray(valor) ? valor : [valor];
    for (const guardado of guardados) {
      if (typeof guardado !== "string") continue;
      const rotulo = campo.options?.find((opcao) => opcao.value === guardado)?.label;
      if (rotulo) partes.push(rotulo);
    }
  }
  return partes;
}

/**
 * Os dígitos de UM valor de campo, só quando ele tem forma de telefone: tirando
 * espaço, parênteses, hífen, ponto e `+`, sobram só dígitos, 8 ou mais. Fora
 * isso, "". A comparação por dígitos é a do telefone; em texto livre, ou com os
 * campos juntos numa string, números soltos casariam ("Pedido 1, item 2" acharia
 * `12`; "TD-17" e "05 unidades" achariam `1705`).
 */
function digitosDeTelefone(valor: string): string {
  const semPontuacao = valor.replace(/[\s()+.-]/g, "");
  return /^\d{8,}$/.test(semPontuacao) ? semPontuacao : "";
}

export function applyFilters(
  leads: Lead[],
  f: LeadFilters,
  contexto?: ContextoDosFiltros,
): Lead[] {
  // O "hoje" de quem olha o funil — NÃO o dia UTC (#2935). `toISOString()`
  // adianta o dia a oeste, e depois das 21h em Brasília "Apenas atrasados"
  // marcava como vencido o negócio que fecha HOJE (`expected_close_date >= today`
  // deixava de excluí-lo). A mesma conta que o resto do produto usa.
  const today = contexto?.hoje ?? diaDeHojeLocal();
  // ─── A BUSCA DO FUNIL IGNORA ACENTO (#3918, fatia 2) ────────────────────
  //
  // Aqui o termo e o texto do card eram só `.toLowerCase()`: "andreia" não
  // achava "Andréia", "joao" não achava "João" — o mesmo buraco que a busca do
  // inbox tinha e que a #3924 fechou no servidor. O funil filtra no CLIENTE,
  // então não há coluna gerada para consultar: a normalização é a MESMA de
  // `lib/inbox/termo-de-busca.ts`, aplicada dos DOIS lados (termo e card), e é
  // isso que faz a simetria — termo com acento acha nome sem acento e vice-versa.
  //
  // O custo é uma normalização NFD por card a cada tecla. A lista do funil é a
  // do quadro (milhares, não milhões) e o filtro já rodava por card; o pior caso
  // conhecido do repo é ~3.900 negócios. Se um dia pesar em perfil, o lugar de
  // consertar é pré-computar o texto do card, não voltar a comparar com acento.
  const search = termoSemAcento(f.search?.trim() ?? "");
  // "(11) 99999-8888" tem de achar o "+5511999998888" gravado: busca feita só de
  // dígitos e pontuação de telefone compara por dígitos. Texto com letra não
  // entra aqui, senão "Pedido 2" casaria todo telefone com um 2.
  const buscaDeTelefone = /^[\d\s()+.-]+$/.test(search) ? search.replace(/\D/g, "") : "";
  // Fora do `filter`: a escolha de E/OU é do filtro, não do card, e calculá-la a
  // cada linha pagaria uma normalização por card — a lista do funil é pequena
  // hoje e não precisa de um laço que cresce com ela.
  const marcadores = marcadoresDoFiltro(f.tag);
  // A configuração do funil é o que transforma o valor guardado em texto
  // pesquisável (tipo do campo e rótulo da opção). Sem ela, nada muda.
  const camposDaBusca = contexto?.camposDoFunil ?? [];
  // ⚠️ E/OU (#1274). O funil filtra no CLIENTE, então não há `cs`/`ov` para
  // delegar: a semântica é reimplementada aqui, e ela tem de ser a MESMA que a do
  // servidor (`lib/inbox/marcador-da-conversa.ts`).
  //
  // E o detalhe que é fácil errar: no servidor o E é `tags.cs.{a,b}` OU
  // `tags_do_contato.cs.{a,b}` — as DUAS etiquetas NA MESMA CAIXA, e as caixas em
  // disjunção. Portanto o E aqui é `cardTemTodasNaMesmaCaixa`, que pergunta caixa
  // por caixa, e o OU entre caixas é o de fora. Um `every` sobre a união das três
  // caixas (o que `cardTemMarcador` devolve) aceitaria "vip na conversa E
  // orçamento no contato" — que é justamente o caso que a issue registra como
  // decisão de produto pendente, e que o servidor NÃO aceita. Aceitar aqui e não
  // lá faria o mesmo filtro dar resultados diferentes em cada lista.
  const passaMarcador = (lead: Lead): boolean => {
    if (marcadores.length === 0) return true;
    if (f.tagMode === "ou") return marcadores.some((m) => cardTemMarcador(lead, m));
    return cardTemTodasNaMesmaCaixa(lead, marcadores);
  };

  return leads.filter((l) => {
    // "Sem responsável" é sem dono NENHUM — lead de dono agente tem dono.
    if (
      f.owner === "unassigned" &&
      (l.owner_user_id !== null || l.owner_agent_id !== null)
    )
      return false;
    if (f.owner && f.owner !== "any" && f.owner !== "unassigned") {
      const agentId = parseAgentOwnerFilter(f.owner);
      if (agentId) {
        if (l.owner_agent_id !== agentId) return false;
      } else if (l.owner_user_id !== f.owner) {
        return false;
      }
    }
    if (f.status && f.status !== "all" && l.status !== f.status) return false;
    // Motivo/categoria só existem em negócio PERDIDO (issue #1537). Escolher um
    // deles é pedir perdas: sem isso, o filtro combinado com a aba "Ganhos"
    // devolvia lista vazia sem dizer por quê.
    if ((f.lostReason || f.lostCategory) && l.status !== "lost") return false;
    if (f.lostReason && l.lost_reason !== f.lostReason) return false;
    if (f.lostCategory) {
      const motivo = l.lost_reason?.trim() ?? "";
      const categoria = motivo ? contexto?.categoriaDo?.(motivo) : undefined;
      /**
       * MOTIVO SEM CATEGORIA É ALCANÇÁVEL (#4437). Antes, a categoria vazia não
       * casava com opção nenhuma do filtro: os motivos administrativos ("É
       * fornecedor", "Card duplicado") ficavam fora de QUALQUER recorte por
       * categoria — o buraco que a tela de Funis chamava de "sem categoria" e o
       * filtro não sabia procurar. O sentinela é o rótulo explícito do relatório,
       * então filtrar e ler o relatório passam a falar do mesmo balde.
       */
      if (f.lostCategory === SEM_CATEGORIA) {
        // Só quem TEM motivo e ele não tem categoria: negócio perdido sem
        // motivo registrado não está "sem categoria", está sem dado — e
        // misturar os dois faria o balde do relatório mentir.
        if (!motivo || categoria) return false;
      } else if (categoria !== f.lostCategory) return false;
    }
    // As TRÊS caixas de marcador (negócio, contato e conversa) — ver
    // lib/kanban/marcadores-do-card.ts. Só `l.tags` deixava o marcador escrito
    // no contato ou na conversa sem casar card nenhum. O E/OU mora em
    // `passaMarcador`, lá em cima.
    if (!passaMarcador(l)) return false;
    if (search) {
      const valoresDosCampos = textoDosCamposDoFunil(l.custom_fields, camposDaBusca);
      if (
        !termoSemAcento(
          `${l.title} ${l.description ?? ""} ${l.contact_phone ?? ""} ${l.contact_label ?? ""} ${l.contact_company_name ?? ""} ${valoresDosCampos.join(" ")}`,
        ).includes(search) &&
        !(buscaDeTelefone && (l.contact_phone ?? "").replace(/\D/g, "").includes(buscaDeTelefone)) &&
        !(
          buscaDeTelefone &&
          valoresDosCampos.some((valor) => digitosDeTelefone(valor).includes(buscaDeTelefone))
        )
      )
        return false;
    }
    // O LIMITE DE VALOR SÓ SE COMPARA COM A MOEDA EM QUE FOI ESCRITO (#1531).
    // Um negócio de 5.000,00 € não "passa" nem "reprova" um mínimo de
    // 1.000,00 R$: responder exigiria converter, e converter é o que a issue
    // proíbe. Ele fica FORA do resultado — a lista diz o que é comparável, não
    // um número que não existe em moeda nenhuma. Lead sem moeda declarada é da
    // moeda da organização (regra em `valueCurrency`), e é nela que o limite
    // nasce por padrão.
    if (typeof f.valueCentsMin === "number" || typeof f.valueCentsMax === "number") {
      const moedaDoLimite = f.valueCurrency ?? null;
      const moedaDoLead = l.currency ?? moedaDoLimite;
      if (moedaDoLimite === null || moedaDoLead !== moedaDoLimite) return false;
      const valor = l.value_cents ?? 0;
      if (typeof f.valueCentsMin === "number" && valor < f.valueCentsMin) return false;
      if (typeof f.valueCentsMax === "number" && valor > f.valueCentsMax) return false;
    }
    if (f.overdueOnly) {
      if (l.status !== "open") return false;
      if (!l.expected_close_date || l.expected_close_date >= today) return false;
    }
    return true;
  });
}
