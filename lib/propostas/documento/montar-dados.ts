// lib/propostas/documento/montar-dados.ts
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { formatCents } from "@/lib/money";
import { FUSO_PADRAO } from "@/lib/tempo/fusos";
import { dataIsoNoFuso } from "../data-no-fuso";

export interface DadosDaPropostaParaDocumento {
  briefing_json: unknown;
  total_cents: number;
  /** `missing` inclui propostas sem itens e itens cujo preço ainda falta. */
  pricing_status?: string;
  codigo_documento?: string;
  moeda: string;
  prazo_dias_uteis: number | null;
  valid_until: string | null;
  created_at: string;
  /**
   * O negócio de onde saem as variáveis `{{lead.<chave>}}` (#4533). Opcional
   * porque nem toda leitura de proposta traz a coluna — sem ela, o dataset é
   * exatamente o de antes, sem `lead`.
   */
  lead_id?: string | null;
}

export interface ContatoParaDocumento {
  name: string | null;
  display_name: string | null;
}

function diasDeValidade(criadaEm: string, validade: string, fuso: string): number {
  // Both values are calendar dates before measuring the number of days between them.
  const dataDaCriacao = dataIsoNoFuso(new Date(criadaEm), fuso);
  return (Date.parse(validade) - Date.parse(dataDaCriacao)) / 86_400_000;
}

/**
 * `{{approval.date}}` é a data em que o CLIENTE assina — ninguém a sabe no
 * envio. Sem valor ela virava pendência em todos os 8 modelos, e a trava de
 * envio recusava toda proposta com modelo (spec de 26/09, §1.5).
 */
export const LINHA_EM_BRANCO = "____/____/______";

/**
 * Monta o objeto de dados que `renderizarDocumento` (M2) consome — spec §7
 * item 1: "briefing_json + proposta + cliente", as três fontes juntas, mais o
 * NEGÓCIO (#4533) quando quem chama já o leu.
 * `investment`, `schedule`, `commercial_terms.validity_days` e `client.name`
 * SEMPRE vêm de coluna gravada (nunca do briefing) — são fato do negócio, não
 * algo que a IA deva inventar ou repetir por conta própria. `numero` continua
 * sempre `null`: o renderer reafirma a regra "número nunca aparece em
 * rascunho" (M2 Global Constraints).
 *
 * `negocio` é o `lead` JÁ FORMATADO (`dadosDoNegocio`): a leitura do card mora
 * em `montarDocumentoDaProposta`, que é o único lugar com `db` e organização.
 * Sem ele — proposta sem `lead_id`, leitura falhando, card vazio — o dataset
 * sai EXATAMENTE como saía antes da #4533.
 */
export function montarDadosDoDocumento(
  proposta: DadosDaPropostaParaDocumento,
  contato: ContatoParaDocumento | null,
  negocio?: Record<string, unknown> | null,
  fuso = FUSO_PADRAO,
): Record<string, unknown> {
  const briefing =
    proposta.briefing_json && typeof proposta.briefing_json === "object" && !Array.isArray(proposta.briefing_json)
      ? (proposta.briefing_json as Record<string, unknown>)
      : {};
  const briefingClient = (
    briefing.client && typeof briefing.client === "object" ? briefing.client : {}
  ) as Record<string, unknown>;
  const briefingCommercialTerms = (
    briefing.commercial_terms && typeof briefing.commercial_terms === "object"
      ? briefing.commercial_terms
      : {}
  ) as Record<string, unknown>;

  const nomeApresentavel = nomeDoContato(contato);
  const company = (briefingClient.company as string | undefined) ?? null;
  const nomeDoBriefing = (briefingClient.name as string | undefined) ?? null;

  const dados: Record<string, unknown> = {
    ...briefing,
    numero: null,
    client: {
      ...briefingClient,
      name: nomeApresentavel ?? nomeDoBriefing ?? null,
      company,
      company_or_name: company ?? nomeApresentavel ?? nomeDoBriefing ?? null,
    },
    investment: {
      total_formatted: proposta.pricing_status === "missing" ? null : formatCents(proposta.total_cents, proposta.moeda),
    },
    proposta: {
      codigo: proposta.codigo_documento ?? "Será atribuído no envio",
      validade: proposta.valid_until ? proposta.valid_until.split("-").reverse().join("/") : null,
      total: proposta.pricing_status === "missing" ? null : formatCents(proposta.total_cents, proposta.moeda),
    },
    schedule: { estimated_days: proposta.prazo_dias_uteis },
    commercial_terms: {
      ...briefingCommercialTerms,
      validity_days: proposta.valid_until ? diasDeValidade(proposta.created_at, proposta.valid_until, fuso) : null,
    },
    approval: { date: LINHA_EM_BRANCO },
  };

  // O card vence o briefing: `{{lead.x}}` é fato do negócio, não algo que a IA
  // escreveu na conversa. Chave vazia nem chega aqui — quem a omitiu foi
  // `dadosDoNegocio`, e é a ausência que vira "[a definir]" na renderização.
  if (negocio && Object.keys(negocio).length > 0) dados.lead = negocio;

  return dados;
}
