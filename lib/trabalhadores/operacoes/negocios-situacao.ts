import { contatosQueRecusaramMarketingNaPlataforma } from "@/lib/campanhas/consulta-de-audiencia";
import { ApiError } from "@/lib/api/types";
import { hashDoEndereco } from "@/lib/campanhas/exclusoes";
import { LOTE_DE_CONTATOS } from "@/lib/followup/inscricao-viva";
import { recusaRegistrada, recusouAtendimentoAutomatizado } from "@/lib/lgpd/recusa-registrada";
import { TAMANHO_DA_PAGINA } from "@/lib/supabase/pagina";
import { instanteDoBanco } from "@/lib/tempo/agora";

import { impedimentosDe } from "./crm-comum";
import type { CtxOperacao, Impedimento } from "./tipos";

/** O que decide se um negócio continua dentro do lote. Lido na prévia e de novo na hora de aplicar. */
export interface SituacaoDoNegocio {
  id: string;
  /** A linha inteira: a régua de campos obrigatórios lê os campos do negócio. */
  linha: Record<string, unknown>;
  status: string;
  etapa_id: string;
  funil_id: string;
  contato_id: string | null;
  responsavel_id: string | null;
  fora_do_comercial: boolean;
  contato_pessoal: boolean;
  pediu_para_nao_receber: boolean;
  /** Uma pessoa está com alguma conversa aberta deste cliente. */
  assumido: boolean;
  /** Há conversa aberta que ainda é da IA. */
  com_a_ia: boolean;
  respondeu_em: string | null;
  canal_id: string | null;
  /** Todos os números em que ele tem conversa. */
  canais: readonly string[];
}

const ENCERRADAS = new Set(["closed", "archived", "resolved"]);

interface Contato {
  id: string;
  phone_number: string | null;
  consent: unknown;
  is_blocked: boolean | null;
  is_personal: boolean | null;
  is_anonymized: boolean | null;
  ai_opt_out: boolean | null;
}
interface Conversa {
  contact_id: string;
  assigned_to_user_id: string | null;
  assignee_kind: string | null;
  bot_silenced_until: string | null;
  status: string | null;
  last_inbound_at: string | null;
  last_message_at: string | null;
  created_at: string;
  channel_session_id: string | null;
  is_group: boolean;
}

/** A ordem de `fn_service_begin`: última mensagem (sem nenhuma, vai por último), depois a mais nova. */
const quando = (data: string | null) => (data ? Date.parse(data) : 0);
const maisRecente = (a: Conversa, b: Conversa) =>
  quando(b.last_message_at) - quando(a.last_message_at) || quando(b.created_at) - quando(a.created_at);

/** Página cheia pode ter sido cortada: sem a conversa que faltou, quem respondeu entraria no lote. */
async function emLotes<T>(ctx: CtxOperacao, tabela: string, colunas: string, coluna: string, ids: readonly string[]): Promise<T[]> {
  const linhas: T[] = [];
  for (let i = 0; i < ids.length; i += LOTE_DE_CONTATOS) {
    const { data, error } = await ctx.admin
      .from(tabela)
      .select(colunas)
      .eq("organization_id", ctx.orgId)
      .in(coluna, ids.slice(i, i + LOTE_DE_CONTATOS));
    if (error) throw new Error(`${tabela}: ${error.message}`);
    if ((data ?? []).length >= TAMANHO_DA_PAGINA) {
      throw new ApiError(422, "historico_grande_demais", undefined, ctx.requestId, "Estes clientes têm histórico demais para conferir de uma vez.");
    }
    linhas.push(...((data ?? []) as T[]));
  }
  return linhas;
}

export async function lerSituacoes(ctx: CtxOperacao, negocioIds: readonly string[]): Promise<Map<string, SituacaoDoNegocio>> {
  const leads = await emLotes<Record<string, unknown>>(ctx, "crm_leads", "*", "id", negocioIds);
  const contatoIds = [...new Set(leads.flatMap((l) => (typeof l.contact_id === "string" ? [l.contact_id] : [])))];
  const contatos = await emLotes<Contato>(
    ctx,
    "contacts",
    "id, phone_number, consent, is_blocked, is_personal, is_anonymized, ai_opt_out",
    "id",
    contatoIds,
  );
  const enderecos = contatos.flatMap((c) => (c.phone_number === null ? [] : [hashDoEndereco(c.phone_number)]));
  const [conversas, exclusoes, recusaram] = await Promise.all([
    emLotes<Conversa>(
      ctx,
      "conversations",
      "contact_id, assigned_to_user_id, assignee_kind, bot_silenced_until, status, last_inbound_at, last_message_at, created_at, channel_session_id, is_group",
      "contact_id",
      contatoIds,
    ),
    emLotes<{ recipient_address_hash: string }>(
      ctx, "campaign_suppressions", "recipient_address_hash", "recipient_address_hash", [...new Set(enderecos)],
    ),
    contatosQueRecusaramMarketingNaPlataforma(ctx.admin, ctx.orgId),
  ]);
  const excluidos = new Set(exclusoes.map((x) => x.recipient_address_hash));
  const contatoPorId = new Map(contatos.map((c) => [c.id, c]));
  const conversasPorContato = new Map<string, Conversa[]>();
  for (const c of conversas) conversasPorContato.set(c.contact_id, [...(conversasPorContato.get(c.contact_id) ?? []), c]);
  const agora = Date.now();

  return new Map(
    leads.map((lead) => {
      const contatoId = (lead.contact_id as string | null) ?? null;
      const contato = contatoId ? contatoPorId.get(contatoId) : undefined;
      const dele = contatoId ? (conversasPorContato.get(contatoId) ?? []) : [];
      const abertas = dele.filter((c) => !ENCERRADAS.has(c.status ?? ""));
      const comPessoa = (c: Conversa) => c.assigned_to_user_id !== null || c.assignee_kind === "user";
      const ultima = dele
        .filter((c) => c.last_inbound_at !== null)
        .sort((a, b) => Date.parse(b.last_inbound_at as string) - Date.parse(a.last_inbound_at as string))[0];
      const situacao: SituacaoDoNegocio = {
        id: lead.id as string,
        linha: lead,
        status: lead.status as string,
        etapa_id: lead.stage_id as string,
        funil_id: lead.pipeline_id as string,
        contato_id: contatoId,
        responsavel_id: (lead.owner_user_id as string | null) ?? null,
        fora_do_comercial: lead.nao_comercial_em != null,
        contato_pessoal: contato?.is_personal === true,
        pediu_para_nao_receber:
          contato !== undefined &&
          (contato.is_blocked === true ||
            contato.is_anonymized === true ||
            contato.ai_opt_out === true ||
            recusaRegistrada(contato.consent, "marketing") ||
            recusouAtendimentoAutomatizado(contato.consent) ||
            recusaram.has(contato.id) ||
            (contato.phone_number !== null && excluidos.has(hashDoEndereco(contato.phone_number)))),
        assumido: abertas.some(comPessoa),
        com_a_ia: abertas.some((c) => !comPessoa(c) && !silenciada(c.bot_silenced_until, agora)),
        respondeu_em: ultima?.last_inbound_at ?? null,
        // Quem nunca escreveu: o número da conversa que o atendimento retomaria.
        canal_id: (ultima ?? dele.filter((c) => !c.is_group).sort(maisRecente)[0])?.channel_session_id ?? null,
        canais: dele.flatMap((c) => (c.is_group || !c.channel_session_id ? [] : [c.channel_session_id])),
      };
      return [situacao.id, situacao] as const;
    }),
  );
}

function silenciada(ate: string | null, agora: number): boolean {
  if (ate === null) return false;
  const fim = instanteDoBanco(ate);
  return fim === null || new Date(fim).getTime() > agora;
}

/** A leitura da prévia: o que não coube numa página impede a mudança, com motivo, em vez de sair pela metade. */
export async function lerParaPrever(ctx: CtxOperacao, negocioIds: readonly string[], impedimentos: Impedimento[]) {
  let situacoes = new Map<string, SituacaoDoNegocio>();
  impedimentos.push(...(await impedimentosDe(async () => { situacoes = await lerSituacoes(ctx, negocioIds); }, "negocio_ids")));
  return situacoes;
}

/** Vale nos dois momentos. Código, nunca frase: a tela traduz. */
export function foraDoLote(s: SituacaoDoNegocio | undefined): string | null {
  if (!s) return "nao_encontrado";
  if (s.contato_pessoal) return "contato_pessoal";
  if (s.fora_do_comercial) return "nao_comercial";
  if (s.status !== "open") return "encerrado";
  if (s.pediu_para_nao_receber) return "pediu_para_nao_receber";
  return null;
}

/** O retrato que a prévia guarda no item, para a aplicação comparar. */
export const retratoDe = (s: SituacaoDoNegocio): Record<string, unknown> => ({
  etapa_id: s.etapa_id,
  responsavel_id: s.responsavel_id,
  assumido: s.assumido,
  respondeu_em: s.respondeu_em,
});

/** O que aconteceu com o cliente entre a prévia e agora. */
export function mudouDesdeAPrevia(antes: Record<string, unknown> | null, s: SituacaoDoNegocio): string | null {
  if (s.etapa_id !== antes?.etapa_id) return "mudou_de_etapa";
  if ((s.assumido && antes.assumido !== true) || (s.responsavel_id !== null && s.responsavel_id !== antes.responsavel_id)) {
    return "assumido_por_pessoa";
  }
  // ponytail: qualquer coisa que o cliente mande conta como resposta, reação inclusive. Erra para o lado de não mexer.
  const visto = typeof antes.respondeu_em === "string" ? Date.parse(antes.respondeu_em) : 0;
  return s.respondeu_em !== null && Date.parse(s.respondeu_em) > visto ? "respondeu" : null;
}
