/**
 * A COTA DE CLIENTES DO PLANO (migration 9836) — a parte que roda no cron
 * horário da cobrança. São duas tarefas:
 *
 *  1. AVISAR em 80%, em 100% e no corte (cota + 10% de cortesia): um item na
 *     Central, um e-mail para quem administra a empresa e outro para o dono da
 *     instalação. `fn_cobranca_avisar_cota` garante um aviso por nível, por mês e
 *     por cota; só quem ganhou a gravação manda e-mail.
 *  2. DEVOLVER à IA as conversas que a cota passou para a equipe, quando a
 *     empresa tem vaga de novo (mês novo ou plano maior) e ninguém da equipe
 *     assumiu nem respondeu.
 *
 * Quem CORTA é o motor, antes de chamar o modelo (`escalarPorCotaDeClientes`,
 * lib/agent-engine/agent/inbound-turn.ts). A cortesia mora só no SQL
 * (`fn_cota_de_clientes`): aqui o limite chega pronto.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

import { enviarAvisoAosAdmins, enviarAvisoAosDonos } from "@/lib/cobranca/emails";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { ehOperante } from "@/lib/organizacao/operante";

import type { TextoDoAviso } from "./avisos";

export type NivelDaCota = 80 | 100 | 110;

interface CotaDaEmpresa {
  organization_id: string;
  nome: string | null;
  status: string;
  locale: string | null;
  cota: number;
  /** A cota mais a cortesia: daqui em diante, conversa nova vai para a equipe. */
  limite: number;
  usados: number;
}

export function nivelDaCota(c: Pick<CotaDaEmpresa, "cota" | "limite" | "usados">): NivelDaCota | null {
  if (c.usados >= c.limite) return 110;
  if (c.usados >= c.cota) return 100;
  return c.usados >= c.cota * 0.8 ? 80 : null;
}

export function textoDaCota(nivel: NivelDaCota, c: Pick<CotaDaEmpresa, "cota" | "limite" | "usados">, idioma: Idioma): TextoDoAviso {
  // «always»: o espanhol não agrupa 4 dígitos por padrão («1800»), e o plano se chama «1.800».
  const n = new Intl.NumberFormat(idioma, { useGrouping: "always" });
  const t = (s: string) =>
    traduzir(s, idioma)
      .replace("{usados}", n.format(c.usados))
      .replace("{cota}", n.format(c.cota))
      .replace("{limite}", n.format(c.limite));
  const caminhoDoBotao = { rotulo: t("Ver planos"), caminho: "/app/settings/billing" };
  switch (nivel) {
    case 80:
      return {
        titulo: t("Sua empresa já usou 80% dos clientes do plano neste mês"),
        corpo: t(
          "Foram atendidos {usados} de {cota} clientes. Ao passar de {limite}, as conversas novas vão para a equipe em vez da IA. Para a IA seguir atendendo todos, mude para um plano maior.",
        ),
        severidade: "warn",
        caminhoDoBotao,
      };
    case 100:
      return {
        titulo: t("Sua empresa usou todos os clientes do plano neste mês"),
        corpo: t(
          "Foram atendidos {usados} clientes e o plano inclui {cota}. A IA segue atendendo até {limite}, sem custo extra. Depois disso, as conversas novas vão para a equipe até o mês virar ou até você mudar para um plano maior.",
        ),
        severidade: "warn",
        caminhoDoBotao,
      };
    case 110:
      return {
        titulo: t("A IA parou de atender conversas novas neste mês"),
        corpo: t(
          "Foram atendidos {usados} clientes e o plano inclui {cota}. Quem já estava conversando hoje segue com a IA; as conversas novas chegam para a equipe responder. Com um plano maior, a IA volta a atender em até uma hora. Sem mudar de plano, ela volta no dia 1º.",
        ),
        severidade: "critical",
        caminhoDoBotao,
      };
  }
}

/** Avisa quem mudou de nível desde a rodada anterior. Devolve quantos avisos saíram. */
export async function avisarCotas(admin: SupabaseClient): Promise<number> {
  const { data, error } = await admin.rpc("fn_cobranca_cotas_do_mes");
  if (error) throw new Error(`cobranca: cotas ilegíveis (${error.code ?? "sem_codigo"})`);
  let avisos = 0;
  for (const empresa of (data ?? []) as CotaDaEmpresa[]) {
    const nivel = nivelDaCota(empresa);
    if (nivel === null || !ehOperante(empresa.status)) continue;
    const org = empresa.organization_id;
    const idioma = normalizarIdioma(empresa.locale);
    const texto = textoDaCota(nivel, empresa, idioma);
    const { data: ganhou, error: erroDoAviso } = await admin.rpc("fn_cobranca_avisar_cota", {
      p_org: org,
      p_cota: empresa.cota,
      p_nivel: nivel,
      p_severidade: texto.severidade,
      p_titulo: texto.titulo,
      p_corpo: texto.corpo,
    });
    if (erroDoAviso) {
      logger.warn("cobranca.aviso_de_cota_nao_registrado", { organization_id: org, codigo: erroDoAviso.code ?? null });
      continue;
    }
    if (ganhou !== true) continue;
    avisos += 1;
    // Os dois são melhor esforço e nunca lançam: a Central já tem o aviso.
    await enviarAvisoAosAdmins(admin, { id: org, idioma }, texto, null);
    await enviarAvisoAosDonos(admin, { idioma, titulo: `${empresa.nome ?? org}: ${texto.titulo}`, corpo: texto.corpo });
  }
  return avisos;
}

const ATOR_DO_CRON = { type: "webhook_source", id: "cron:cobranca" } as const;

/** Devolve à IA o que a cota parou e já tem vaga. Devolve quantas voltaram. */
export async function devolverParadasPelaCota(admin: SupabaseClient, agora: Date = new Date()): Promise<number> {
  // ponytail: 100 por hora. Uma empresa com mais paradas que isso leva algumas
  // rodadas; a conversa em que o cliente escreve antes volta pela equipe.
  const { data, error } = await admin.rpc("fn_conversas_paradas_pela_cota", { p_max: 100 });
  if (error) throw new Error(`cobranca: conversas paradas pela cota ilegíveis (${error.code ?? "sem_codigo"})`);
  let devolvidas = 0;
  const requestId = randomUUID();
  for (const c of (data ?? []) as Array<{ organization_id: string; conversation_id: string; parada_em: string; desde: string }>) {
    const r = await devolverAtendimentoAoAgente(
      { supabase: admin, organizationId: c.organization_id, actor: ATOR_DO_CRON, requestId },
      {
        conversationId: c.conversation_id,
        origem: {
          automatica: {
            minutos: Math.max(0, Math.round((agora.getTime() - Date.parse(c.parada_em)) / 60_000)),
            motivo: "O plano voltou a ter clientes disponíveis: o atendimento voltou para a IA",
          },
        },
        // Sem dono é precondição; quem assumiu ou respondeu depois da leitura ganha.
        expectedAssignee: null,
        semSinalHumanoDesde: c.desde,
      },
    );
    if (r.ok) devolvidas += 1;
    // `assignment_conflict` sem detalhe é corrida: uma pessoa assumiu no meio, e está certo.
    else if (!(r.erro === "assignment_conflict" && r.detalhe === undefined)) {
      logger.warn("cobranca.cota_devolucao_falhou", { organization_id: c.organization_id, conversation_id: c.conversation_id, erro: r.erro });
    }
  }
  return devolvidas;
}
