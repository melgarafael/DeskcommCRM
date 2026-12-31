/**
 * O WEBHOOK DO CANAL SOCIAL ESTÁ NO ENDEREÇO CERTO? — e o canal precisa dizer
 * quando não está (#2863).
 *
 * ─── O defeito medido ───────────────────────────────────────────────────────
 *
 * `install.sh --yes` com `DOMAIN` novo sobe o CRM no endereço novo, mas as
 * assinaturas do Zernio (Instagram/Facebook) continuam em
 * `https://<domínio-antigo>/api/v1/webhooks/channel/<token>`. A ingestão casa
 * pelo TOKEN do caminho, não pelo host — então o CRM não percebe nada, os canais
 * seguem `WORKING` e as DMs param de chegar quando o domínio antigo cai.
 *
 * A ação de ressincronizar já existe (`ressincronizarAssinaturaSocial`, #2867).
 * O que faltava era a METADE que faz alguém usá-la: comparar a assinatura
 * registrada com a origem atual e mostrar o desalinhamento na tela.
 *
 * ─── Por que o estado é DERIVADO, e não uma coluna ──────────────────────────
 *
 * `WORKING` é o que deixa o envio sair (`messages/_handler`). Gravar outro
 * status na coluna por causa da URL barraria o envio de um canal que ainda
 * atende quem já está na conversa — o mesmo raciocínio de
 * `lib/channels/health.ts` para o número que não recebe. O banco fica como
 * está; o que muda é o que a tela lê (`status_efetivo` na rota).
 *
 * ─── Por que LER, e não tentar corrigir sozinho ─────────────────────────────
 *
 * GET não escreve no provedor: um carregamento de tela que dispara PUT em
 * assinatura alheia é um efeito colateral que ninguém pediu. A leitura é uma só
 * por organização (`webhooks/settings` lista todas), e o conserto continua na
 * ação explícita da tela.
 *
 * ─── O que este módulo NÃO faz ──────────────────────────────────────────────
 *
 * Não toca `channel_sessions` (nenhum arquivamento, token ou vínculo de agente)
 * e não chama a API real do provedor em teste — o cliente é dublado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { logger } from "@/lib/logger";

import { SOCIAL_PROVIDER } from "./catalog";
import { socialRequest, SocialError } from "./client";
import { readSocialIntegration } from "./store";

/** O caminho que identifica a assinatura DESTA linha. O host pode ter mudado. */
export function caminhoDoWebhook(token: string): string {
  return `/api/v1/webhooks/channel/${token}`;
}

export type MotivoDoWebhook =
  "origem_diferente" | "assinatura_ausente" | "assinatura_desligada" | "leitura_falhou";

/**
 * `status` é o que a tela mostra no lugar de `WORKING`.
 *
 * `pode_ressincronizar` é a única coisa que decide se o botão fica habilitado:
 * sem assinatura não há o que regravar, e uma assinatura desligada que já aponta
 * para a origem atual não é religada às cegas pela ação (`store.ts` recusa).
 */
export type EstadoDoWebhook =
  | {
      status: "alinhado";
      motivo: null;
      origem_registrada: string;
      origem_atual: string;
      pode_ressincronizar: false;
    }
  | {
      status: "webhook_desalinhado";
      motivo: "origem_diferente";
      origem_registrada: string;
      origem_atual: string;
      pode_ressincronizar: true;
    }
  | {
      status: "webhook_sem_assinatura";
      motivo: "assinatura_ausente";
      origem_registrada: null;
      origem_atual: string;
      pode_ressincronizar: false;
    }
  | {
      status: "webhook_desligado";
      motivo: "assinatura_desligada";
      origem_registrada: string;
      origem_atual: string;
      pode_ressincronizar: false;
    }
  | {
      status: "webhook_nao_verificado";
      motivo: "leitura_falhou";
      origem_registrada: null;
      origem_atual: string;
      pode_ressincronizar: false;
    };

function semAssinatura(origemAtual: string): EstadoDoWebhook {
  return {
    status: "webhook_sem_assinatura",
    motivo: "assinatura_ausente",
    origem_registrada: null,
    origem_atual: origemAtual,
    pode_ressincronizar: false,
  };
}

function naoVerificado(origemAtual: string): EstadoDoWebhook {
  return {
    status: "webhook_nao_verificado",
    motivo: "leitura_falhou",
    origem_registrada: null,
    origem_atual: origemAtual,
    pode_ressincronizar: false,
  };
}

/**
 * Compara a ORIGEM da assinatura registrada com a origem atual da instalação.
 *
 * Só a origem importa: o caminho carrega o token e é o que a ingestão usa para
 * casar o canal. Um caminho diferente é outro canal, e quem o encontra é o
 * `endsWith` de `estadoDosWebhooksSociais`, não esta função.
 */
export function classificarWebhook(registrada: string, atual: string): EstadoDoWebhook {
  let origemRegistrada: string;
  try {
    origemRegistrada = new URL(registrada).origin;
  } catch {
    // URL que não dá para ler não autoriza afirmar desalinhamento: o aviso diz
    // que não deu para verificar, e a ação não é oferecida.
    return naoVerificado(atual);
  }
  if (origemRegistrada === atual) {
    return {
      status: "alinhado",
      motivo: null,
      origem_registrada: origemRegistrada,
      origem_atual: atual,
      pode_ressincronizar: false,
    };
  }
  return {
    status: "webhook_desalinhado",
    motivo: "origem_diferente",
    origem_registrada: origemRegistrada,
    origem_atual: atual,
    pode_ressincronizar: true,
  };
}

const listaDeAssinaturas = z.object({
  webhooks: z.array(z.object({ _id: z.string(), url: z.string(), isActive: z.boolean() })),
});

/**
 * Um estado por canal ativo, casando a assinatura pelo SUFIXO do caminho — o
 * mesmo casamento de `connectSocialInbox`, `apagarAssinaturasDoCaminho` e
 * `ressincronizarAssinaturaSocial`.
 *
 * Falha de leitura do provedor NÃO derruba o GET: devolve `nao_verificado` para
 * todos e registra o motivo no log. A tela mostra que não deu para conferir, em
 * vez de um falso "está tudo bem" — que é o silêncio que o #2863 fechou.
 */
export async function estadoDosWebhooksSociais(
  db: SupabaseClient,
  org: string,
  publicBase: string,
): Promise<Map<string, EstadoDoWebhook>> {
  const integration = await readSocialIntegration(db, org);
  if (!integration) return new Map();

  const { data, error } = await db
    .from("channel_sessions")
    .select("id, webhook_path_token")
    .eq("organization_id", org)
    .eq("provider", SOCIAL_PROVIDER)
    .is("archived_at", null);
  if (error) throw new SocialError("Não foi possível ler os canais para conferir o webhook.", 500);

  const canais = (data ?? []) as { id: string; webhook_path_token: string | null }[];
  if (canais.length === 0) return new Map();

  let assinaturas: z.infer<typeof listaDeAssinaturas>["webhooks"];
  try {
    assinaturas = listaDeAssinaturas.parse(
      await socialRequest(integration.key, "webhooks/settings"),
    ).webhooks;
  } catch (err) {
    logger.warn("Não foi possível ler as assinaturas de webhook dos canais sociais", {
      organization_id: org,
      erro: err instanceof Error ? err.message : String(err),
    });
    return new Map(canais.map((c) => [c.id, naoVerificado(publicBase)]));
  }

  const estados = new Map<string, EstadoDoWebhook>();
  for (const canal of canais) {
    if (typeof canal.webhook_path_token !== "string" || canal.webhook_path_token.length === 0) {
      estados.set(canal.id, semAssinatura(publicBase));
      continue;
    }
    const caminho = caminhoDoWebhook(canal.webhook_path_token);
    const achada = assinaturas.find((w) => w.url.endsWith(caminho));
    if (!achada) {
      estados.set(canal.id, semAssinatura(publicBase));
      continue;
    }
    if (!achada.isActive) {
      // Desligada no domínio atual não é desalinhamento: a ação de ressincronizar
      // recusa religar às cegas (a falha pode ter outro motivo), então o botão
      // não é oferecido — mas o silêncio de `WORKING` também não volta.
      const classificada = classificarWebhook(achada.url, publicBase);
      estados.set(
        canal.id,
        classificada.status === "alinhado"
          ? {
              status: "webhook_desligado",
              motivo: "assinatura_desligada",
              origem_registrada: classificada.origem_registrada,
              origem_atual: publicBase,
              pode_ressincronizar: false,
            }
          : classificada,
      );
      continue;
    }
    estados.set(canal.id, classificarWebhook(achada.url, publicBase));
  }
  return estados;
}
