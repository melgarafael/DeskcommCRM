/**
 * As LEITURAS que o catálogo de recursos opcionais consome — só servidor.
 *
 * Separado de `catalogo.ts` porque aqui entram banco, `.env` e credencial: o
 * catálogo fica puro e testável, e é só este arquivo que sabe de onde vem cada
 * resposta. Toda leitura reusa o detector que a tela do próprio recurso já usa
 * — nenhuma regra nova de "está configurado".
 *
 * ⚠️ NENHUM VALOR DE SEGREDO SAI DAQUI. Só booleanos: "configurado" ou não.
 *
 * Nunca lança. Uma fonte que falha vira `null`, e o catálogo a mostra como
 * "Não consegui ler agora" — nunca como "desligado".
 */
import { microsoftEstaConfigurada } from "@/lib/agenda/microsoft/config";
import type { SupabaseClient } from "@supabase/supabase-js";

import { googleEstaConfigurado } from "@/lib/agenda/google/config";
import { canalGraphParceiroLigado } from "@/lib/channels/graph-parceiro/credentials";
import { appDaMeta } from "@/lib/channels/meta/app";
import { emailConfigurado } from "@/lib/email/roteador";
import { env } from "@/lib/env";
import { lerPoliticaAssistente } from "@/lib/instalacao/politica-assistente";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { vapidPronto } from "@/lib/notifications/vapid";
import { isConfigured as nuvemshopConfigurada } from "@/lib/nuvemshop/config";
import { googleAdsEstaConfigurado } from "@/lib/plataformas-de-anuncio/google/config";
import { getWacallsClient } from "@/lib/wacalls/client";
import { telefoniaEmUso } from "@/lib/telefonia/em-uso";
import { servidorDeVideoResponde, videochamadaDaInstalacao } from "@/lib/video/servidor";
import { asteriskNoAr } from "@/lib/voip/asterisk-no-ar";

import type { DeteccaoDoServidor, FontesDeEstado } from "./catalogo";

async function detectar(
  id: string,
  ler: () => DeteccaoDoServidor | Promise<DeteccaoDoServidor>,
): Promise<[string, DeteccaoDoServidor]> {
  try {
    return [id, await ler()];
  } catch (erro) {
    logger.warn("recursos opcionais: detecção falhou — a tela mostra 'não consegui ler'", {
      recurso: id,
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return [id, null];
  }
}

/** O que o servidor tem configurado, por `id` do catálogo. */
export async function detectarServidor(): Promise<Record<string, DeteccaoDoServidor>> {
  const pares = await Promise.all([
    detectar("email", emailConfigurado),
    detectar("google_agenda", googleEstaConfigurado),
    detectar("microsoft_agenda", microsoftEstaConfigurada),
    detectar("meta", async () => {
      const app = await appDaMeta();
      return Boolean(app.appSecret && app.verifyToken);
    }),
    detectar("graph_parceiro", () => canalGraphParceiroLigado()),
    detectar("voz_whatsapp", () => getWacallsClient() !== null),
    // Serviço de fora do app: configurado não basta, ele precisa responder. Sem o
    // "sem resposta" a lista dizia "Configurado" com toda sala abrindo em erro.
    detectar("videochamada_jitsi", async () => {
      const { ligada, endereco } = await videochamadaDaInstalacao();
      if (!ligada || !endereco) return false;
      return (await servidorDeVideoResponde(endereco)) || "sem_resposta";
    }),
    detectar("telefonia_sip", async () => {
      const { ARI_URL, ARI_USERNAME, ARI_PASSWORD } = process.env;
      if (!ARI_URL || !ARI_USERNAME || !ARI_PASSWORD) return false;
      return (await asteriskNoAr()) || "sem_resposta";
    }),
    detectar("nuvemshop", nuvemshopConfigurada),
    detectar("google_ads", () => googleAdsEstaConfigurado()),
    detectar("web_push", vapidPronto),
    detectar("transcricao", () => env.TRANSCRIPTION_BASE_URL.trim().length > 0),
  ]);
  return Object.fromEntries(pares);
}

/** Fontes da tela da empresa. `organizationId` vem da SESSÃO, nunca da requisição. */
export async function fontesDaEmpresa(db: SupabaseClient, organizationId: string): Promise<FontesDeEstado> {
  const [modulos, settings, telefonia, ativacao] = await Promise.all([
    // ponytail: `modulosLigados` falha fechada (erro de banco = nenhum módulo) e não
    // distingue "desligado" de "não li". Para a tela que só informa, isso vira
    // "desligado"; separar os dois pede mudar o contrato dele, e não é deste PR.
    // #3868: com a organização, a tela da empresa mostra o que vale PARA ELA — a
    // exceção dela, não o interruptor largo da instalação.
    modulosLigados(db, organizationId),
    (async (): Promise<FontesDeEstado["settings"]> => {
      try {
        const { data, error } = await db
          .from("organizations")
          .select("settings")
          .eq("id", organizationId)
          .maybeSingle();
        if (error || !data) return null;
        const s = (data as { settings?: unknown }).settings;
        return s && typeof s === "object" && !Array.isArray(s) ? (s as Record<string, unknown>) : {};
      } catch {
        return null;
      }
    })(),
    // #1290: o mesmo sinal que o menu usa para mostrar Chamadas. Em paralelo,
    // então a tela de Recursos opcionais não paga uma espera a mais.
    telefoniaEmUso(db, organizationId),
    lerPoliticaAssistente(db),
  ]);
  return { modulos, settings, telefonia, politicaAssistente: ativacao?.politica ?? null, servidor: {} };
}
