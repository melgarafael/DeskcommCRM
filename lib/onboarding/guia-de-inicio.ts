/**
 * O GUIA DE PRIMEIROS PASSOS — o que falta para a empresa nova começar a atender.
 *
 * O wizard monta o funcionário, mas o atendimento só começa com coisas que ficam
 * FORA dele. A mais cara: todo número nasce em modo de teste com a lista vazia
 * (`metadataInicialDoCanal`), então quem comprou sozinho conectava o WhatsApp,
 * publicava o agente e a IA não respondia a ninguém, sem nada dizendo por quê.
 *
 * Cada passo é um FATO lido do banco, nunca um visto que a pessoa marca: o passo
 * que se desfaz (número arquivado, agente despublicado) volta a aparecer.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { lerEstadoDoCanal } from "@/lib/channels/estado";
import { listSelectableChannels } from "@/lib/channels/selectable";
import { logger } from "@/lib/logger";

export interface FatosDaGuia {
  canais: { utilizavel: boolean; aberto: boolean }[];
  agentePublicado: boolean;
  conhecimento: boolean;
  iaRespondeu: boolean;
  retornoAtivo: boolean;
  pessoas: number;
}

export interface PassoDaGuia {
  id: "numero" | "agente" | "conhecimento" | "abrir" | "resposta" | "retorno" | "equipe";
  titulo: string;
  porQue: string;
  botao: string;
  href: string;
  feito: boolean;
  /** Ajuda, mas não impede o atendimento de começar: fica fora da conta. */
  opcional: boolean;
}

/** Textos em português: a tela traduz. A ordem é a de quem está montando. */
export function montarGuia(f: FatosDaGuia): PassoDaGuia[] {
  const conectados = f.canais.filter((c) => c.utilizavel);
  return [
    {
      id: "numero",
      titulo: "Conecte seu WhatsApp",
      porQue: "Sem número, nenhuma conversa chega.",
      botao: "Abrir Conexões",
      href: "/app/connections",
      feito: conectados.length > 0,
      opcional: false,
    },
    {
      id: "conhecimento",
      titulo: "Ensine seu negócio ao agente",
      porQue: "Preços, horários e perguntas frequentes: ele só responde o que está escrito aqui.",
      botao: "Abrir materiais",
      href: "/app/ai/knowledge/sources",
      feito: f.conhecimento,
      opcional: false,
    },
    {
      id: "agente",
      titulo: "Publique seu agente",
      porQue: "Em rascunho ele não atende. Antes de publicar, converse com ele na aba Teste.",
      botao: "Abrir agentes",
      href: "/app/ai/agents",
      feito: f.agentePublicado,
      opcional: false,
    },
    {
      id: "abrir",
      titulo: "Libere a IA para seus clientes",
      porQue:
        "Todo número novo começa em modo de teste: a IA só responde aos telefones que você autorizar. Em Conexões, abra “Configurar acesso da IA” e libere o atendimento ao público.",
      botao: "Liberar em Conexões",
      href: "/app/connections",
      feito: conectados.some((c) => c.aberto),
      opcional: false,
    },
    {
      id: "resposta",
      titulo: "Receba a primeira conversa",
      porQue: "Mande uma mensagem de outro celular para o seu número e veja o agente responder.",
      botao: "Abrir conversas",
      href: "/app/inbox",
      feito: f.iaRespondeu,
      opcional: false,
    },
    {
      id: "retorno",
      titulo: "Volte a falar com quem não respondeu",
      porQue: "Um follow-up automático escreve sozinho para quem parou no meio da conversa.",
      botao: "Criar follow-up",
      href: "/app/ai/followups",
      feito: f.retornoAtivo,
      opcional: true,
    },
    {
      id: "equipe",
      titulo: "Convide sua equipe",
      porQue: "Cada pessoa entra com a própria conta e atende pela mesma caixa.",
      botao: "Convidar",
      href: "/app/team",
      feito: f.pessoas > 1,
      opcional: true,
    },
  ];
}

export function progressoDaGuia(passos: PassoDaGuia[]): {
  feitos: number;
  total: number;
  completa: boolean;
} {
  const contam = passos.filter((p) => !p.opcional);
  const feitos = contam.filter((p) => p.feito).length;
  return { feitos, total: contam.length, completa: feitos === contam.length };
}

/** `null` = não deu para ler. Quem chama não mostra guia, nunca um guia errado. */
export async function lerFatosDaGuia(
  admin: SupabaseClient,
  orgId: string,
): Promise<FatosDaGuia | null> {
  try {
    const existe = (tabela: string) => admin.from(tabela).select("id").eq("organization_id", orgId);
    const [canais, agentes, materiais, produtos, respostas, fluxos, pessoas] = await Promise.all([
      listSelectableChannels(admin, orgId),
      existe("ai_agents").is("archived_at", null).not("published_version_id", "is", null).limit(1),
      existe("ai_knowledge_sources").eq("is_active", true).limit(1),
      existe("catalog_products").limit(1),
      // `sent_via` e não `ai_agent_runs`: o motor de atendimento não grava turno real lá.
      existe("messages").eq("direction", "outbound").eq("sent_via", "ai").limit(1),
      existe("followup_flow_pointers").eq("status", "active").limit(1),
      admin
        .from("user_organizations")
        .select("user_id")
        .eq("organization_id", orgId)
        .is("revoked_at", null)
        .limit(2),
    ]);
    const erro = [agentes, materiais, produtos, respostas, fluxos, pessoas].find(
      (r) => r.error,
    )?.error;
    if (erro) throw new Error(erro.message);
    return {
      canais: canais.map((c) => ({
        utilizavel: lerEstadoDoCanal(c.status).utilizavel,
        // `allowlist` (IA restrita por origem) ainda não atende o cliente comum: o passo segue aberto.
        aberto: c.acessoDaAi.mode === "open",
      })),
      agentePublicado: (agentes.data ?? []).length > 0,
      conhecimento: (materiais.data ?? []).length > 0 || (produtos.data ?? []).length > 0,
      iaRespondeu: (respostas.data ?? []).length > 0,
      retornoAtivo: (fluxos.data ?? []).length > 0,
      pessoas: (pessoas.data ?? []).length,
    };
  } catch (e) {
    logger.warn("guia de primeiros passos: leitura falhou", {
      organization_id: orgId,
      detalhe: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}

/** Depois disto a faixa some sozinha; a tela continua no menu de Configurações. */
export const DIAS_DA_FAIXA_DA_GUIA = 30;

/**
 * A faixa só aparece para empresa recém-configurada que não a dispensou. É esta
 * função que faz a empresa antiga não pagar nenhuma consulta a mais por tela.
 */
export function faixaDaGuiaCabe(
  org: { onboarded_at: string | null; settings: unknown },
  agora: Date,
): boolean {
  if (!org.onboarded_at) return false;
  const guia = (org.settings as { guia_de_inicio?: { dispensada_em?: unknown } } | null)
    ?.guia_de_inicio;
  if (guia?.dispensada_em) return false;
  const idade = agora.getTime() - new Date(org.onboarded_at).getTime();
  return idade >= 0 && idade < DIAS_DA_FAIXA_DA_GUIA * 86_400_000;
}

export type FaixaDaGuia = { feitos: number; total: number; proximo: string } | null;

export async function lerFaixaDaGuia(admin: SupabaseClient, orgId: string): Promise<FaixaDaGuia> {
  const fatos = await lerFatosDaGuia(admin, orgId);
  if (!fatos) return null;
  const passos = montarGuia(fatos);
  const { feitos, total, completa } = progressoDaGuia(passos);
  const proximo = passos.find((p) => !p.opcional && !p.feito);
  return completa || !proximo ? null : { feitos, total, proximo: proximo.titulo };
}
