/**
 * AS NOTAS DO LEAD EM TODAS AS CONVERSAS DELE (fork, decisão de 12/12).
 *
 * Toda nota pertence ao lead/contato, não a uma conversa. Uma pessoa pode ter
 * N conversas (outro número nosso, outro canal, conversa arquivada) e N
 * negócios; a nota gravada numa delas tem de aparecer em todas.
 *
 * O vínculo é DERIVADO NA LEITURA, sem coluna nova e sem mexer em RLS: quem
 * carrega (`carregar-notas-do-lead.ts`) lê com o cliente do usuário, então a
 * organização e a visibilidade por setor continuam decididas pelas policies
 * de sempre. Este módulo é a parte pura: junta, deduplica e ordena.
 *
 * ═══ Deduplicação do resumo do 3C ═══
 * O mesmo resumo vive em dois lugares: a atividade do card
 * (`crm_lead_activities`, `source_module = 'tres_c_transcricao'`,
 * `payload.chamada_id`) e a nota interna da conversa, cujo `id` é
 * `idDaNotaDaLigacao(org, chamada)`. Se a nota da conversa está visível, a
 * atividade sai; se não está (conversa de outro setor, lead sem conversa), a
 * atividade aparece no lugar dela. Nada é apagado.
 *
 * Sem I/O e sem `node:crypto` aqui: a função que deriva o id da nota entra por
 * parâmetro, para o módulo servir à tela e aos testes.
 */
import { AUTOR_DA_NOTA_DA_LIGACAO } from "@/lib/escalacao/memoria-da-ligacao";

/** De onde a nota vem, vista da conversa que está aberta. */
export type OrigemDaNota = "esta_conversa" | "outra_conversa" | "negocio";

export interface NotaDoLead {
  id: string;
  origem: OrigemDaNota;
  /** `null` só na nota do negócio (atividade do card), que não mora em conversa. */
  conversation_id: string | null;
  body: string;
  created_by_user_id: string | null;
  created_by_name: string | null;
  created_at: string;
  media_storage_path: string | null;
  media_mime: string | null;
  media_size_bytes: number | null;
  media_expired_at: string | null;
  media_retention_days: number | null;
  /** Canal/número da conversa de onde a nota veio (nota de conversa). */
  conversa_rotulo: string | null;
  /** O negócio, só quando o contato tem MAIS de um negócio visível. */
  negocio_titulo: string | null;
  /**
   * A conversa é de OUTRO contato do negócio (o "related" de `crm_lead_links`:
   * cônjuge, sócio, contador), não do contato desta conversa.
   */
  contato_relacionado: boolean;
  /** O nome desse outro contato (só quando `contato_relacionado`). */
  contato_rotulo: string | null;
}

/**
 * O FIO mostra as notas de conversas de contatos "related"? Decisão interna e
 * reversível de 12/12 (até o Gabriel responder): NÃO — no fio entram só as
 * conversas do PRÓPRIO contato e as notas do negócio; as dos relacionados
 * ficam só no painel, com o nome do contato. Ligar = `true` (vale para todas
 * as organizações; não é configuração por org).
 */
export const FIO_MOSTRA_CONTATOS_RELACIONADOS = false;

export interface NotaDeConversaLida {
  id: string;
  conversation_id: string;
  body: string;
  created_by_user_id: string | null;
  created_by_name: string | null;
  created_at: string;
  media_storage_path?: string | null;
  media_mime?: string | null;
  media_size_bytes?: number | null;
  media_expired_at?: string | null;
  media_retention_days?: number | null;
}

export interface ConversaDoLead {
  id: string;
  rotulo: string | null;
  /** Nome do contato quando a conversa é de um contato "related" do negócio; `null` = o próprio contato. */
  contatoRelacionado?: string | null;
}

export interface NegocioDoLead {
  id: string;
  title: string | null;
}

export interface AtividadeDeNota {
  id: string;
  lead_id: string | null;
  source_module: string | null;
  type: string;
  reason: string | null;
  payload: Record<string, unknown> | null;
  performed_at: string;
  performed_by_user_id: string | null;
}

/** O mesmo valor de `MODULO_DA_ANOTACAO` (`lib/webhooks/tres-c-transcricao.ts`), que puxa `node:crypto`. */
export const MODULO_DO_RESUMO_3C = "tres_c_transcricao";

/** O texto que a nota do negócio mostra: o resumo do 3C inteiro, ou o motivo. */
export function corpoDaAtividade(a: AtividadeDeNota): string {
  const resumo = a.payload?.resumo_da_ligacao;
  if (a.source_module === MODULO_DO_RESUMO_3C && typeof resumo === "string" && resumo.trim() !== "") {
    return resumo.trim();
  }
  return (a.reason ?? "").trim();
}

function chamadaDaAtividade(a: AtividadeDeNota): string | null {
  if (a.source_module !== MODULO_DO_RESUMO_3C) return null;
  const c = a.payload?.chamada_id;
  return typeof c === "string" && c.trim() !== "" ? c : null;
}

export interface EntradaDaMescla {
  conversaAtualId: string;
  conversas: ConversaDoLead[];
  notas: NotaDeConversaLida[];
  negocios: NegocioDoLead[];
  atividades: AtividadeDeNota[];
  /** `idDaNotaDaLigacao(org, chamada)` com a organização já fixada. */
  idDaNotaDaChamada: (chamadaId: string) => string;
}

/** Junta notas de conversa e notas do negócio, sem repetir, em ordem de tempo. */
export function mesclarNotasDoLead(e: EntradaDaMescla): NotaDoLead[] {
  const porConversa = new Map(e.conversas.map((c) => [c.id, c] as const));
  const tituloDoNegocio = new Map(e.negocios.map((n) => [n.id, n.title] as const));
  const variosNegocios = e.negocios.length > 1;

  const saida: NotaDoLead[] = [];
  const idsDeNota = new Set<string>();

  for (const n of e.notas) {
    if (idsDeNota.has(n.id)) continue;
    idsDeNota.add(n.id);
    const daAtual = n.conversation_id === e.conversaAtualId;
    const conversa = porConversa.get(n.conversation_id);
    const relacionado = !daAtual && conversa?.contatoRelacionado != null;
    saida.push({
      id: n.id,
      origem: daAtual ? "esta_conversa" : "outra_conversa",
      conversation_id: n.conversation_id,
      body: n.body,
      created_by_user_id: n.created_by_user_id,
      created_by_name: n.created_by_name,
      created_at: n.created_at,
      media_storage_path: n.media_storage_path ?? null,
      media_mime: n.media_mime ?? null,
      media_size_bytes: n.media_size_bytes ?? null,
      media_expired_at: n.media_expired_at ?? null,
      media_retention_days: n.media_retention_days ?? null,
      conversa_rotulo: daAtual ? null : (conversa?.rotulo ?? null),
      negocio_titulo: null,
      contato_relacionado: relacionado,
      contato_rotulo: relacionado ? (conversa?.contatoRelacionado ?? null) : null,
    });
  }

  const idsDeAtividade = new Set<string>();
  for (const a of e.atividades) {
    if (a.type !== "note" || idsDeAtividade.has(a.id)) continue;
    idsDeAtividade.add(a.id);
    const chamada = chamadaDaAtividade(a);
    // O mesmo resumo já está numa nota de conversa visível: fica só ela.
    if (chamada && idsDeNota.has(e.idDaNotaDaChamada(chamada))) continue;
    const body = corpoDaAtividade(a);
    if (!body) continue;
    saida.push({
      id: `atividade:${a.id}`,
      origem: "negocio",
      conversation_id: null,
      body,
      created_by_user_id: a.performed_by_user_id,
      created_by_name: a.source_module === MODULO_DO_RESUMO_3C ? AUTOR_DA_NOTA_DA_LIGACAO : null,
      created_at: a.performed_at,
      media_storage_path: null,
      media_mime: null,
      media_size_bytes: null,
      media_expired_at: null,
      media_retention_days: null,
      conversa_rotulo: null,
      negocio_titulo: variosNegocios && a.lead_id ? (tituloDoNegocio.get(a.lead_id) ?? null) : null,
      contato_relacionado: false,
      contato_rotulo: null,
    });
  }

  // Ordem estável por instante; empate mantém nota de conversa antes da do negócio.
  return saida
    .map((n, i) => ({ n, i, t: new Date(n.created_at).getTime() }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.n);
}

/** "De outra conversa · whatsapp · Loja 2" / "Nota do negócio · Apto 302". `null` = nota desta conversa (ou nota comum). */
export function procedenciaDaNota(note: object, t: (texto: string) => string): string | null {
  if (!("origem" in note)) return null;
  const n = note as NotaDoLead;
  if (n.origem === "esta_conversa") return null;
  if (n.origem === "outra_conversa") {
    return [t("De outra conversa"), n.contato_relacionado ? n.contato_rotulo : null, n.conversa_rotulo]
      .filter((p): p is string => typeof p === "string" && p.trim() !== "")
      .join(" · ");
  }
  return n.negocio_titulo ? `${t("Nota do negócio")} · ${n.negocio_titulo}` : t("Nota do negócio");
}

/**
 * As notas que o FIO acrescenta: tudo que NÃO é da conversa aberta (essas já
 * vêm do hook de sempre), menos as de contatos relacionados quando
 * `FIO_MOSTRA_CONTATOS_RELACIONADOS` está desligado.
 */
export function notasDeFora(
  notas: NotaDoLead[],
  mostraRelacionados: boolean = FIO_MOSTRA_CONTATOS_RELACIONADOS,
): NotaDoLead[] {
  return notas.filter((n) => n.origem !== "esta_conversa" && (mostraRelacionados || !n.contato_relacionado));
}
