/**
 * canal-mudo-watcher — o canal que nasce mudo não fica mudo em silêncio.
 *
 * Decisão do dono (doc 11, opção B): o canal de WhatsApp continua nascendo em
 * modo de teste, que é o certo — ninguém recebe resposta automática por
 * acidente durante a configuração —, e o SISTEMA passa a não deixar esquecer.
 *
 * O esquecimento é o defeito inteiro, e o sintoma é o pior possível: as
 * mensagens CHEGAM no Inbox, tudo parece funcionar, e a IA nunca responde. Quem
 * instalou conclui que o produto está quebrado, não que falta um clique. A tela
 * de Conexões já diz "Nenhum número autorizado — a IA não responde ninguém
 * neste canal"; este cron alcança quem não abre Conexões.
 *
 * ── Por que um cron próprio, diário ─────────────────────────────────────────
 *
 * O `channel-health` roda de 5 em 5 minutos e faz uma chamada de REDE por
 * sessão (teto de 50). Esta varredura não fala com ninguém: é leitura de banco,
 * e a régua dela é "alguns dias". Pendurá-la lá custaria 288 varreduras por dia
 * para um estado que muda em dias, e ficaria limitada pelo teto de rede alheio.
 *
 * ── O laço de retorno (DoD 13) ──────────────────────────────────────────────
 *
 * A MESMA rodada que abre o aviso o fecha quando ele deixa de ser verdade:
 * canal que ganhou número, saiu do modo de teste ou foi arquivado tem o aviso
 * resolvido com o motivo no corpo. Aviso que só some no clique de alguém vira
 * lista que ninguém lê — e, aqui, viraria mentira: o canal já responde.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  avaliarCanal,
  DIAS_ATE_AVISAR,
  KIND_CANAL_MUDO,
  type AtendimentoDoCanal,
  type CanalParaAvaliar,
  type MotivoDaResolucao,
  type MotivoDoAviso,
} from "@/lib/channels/canal-mudo";
import { estadoDoAgente } from "@/lib/ai/agents/no-ar";
import { REDES_COM_TESTADOR_SOCIAL } from "@/lib/ai/elegibilidade/pre-go-live";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import type { Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { autorizaCron } from "@/lib/auth/cron-auth";

export const dynamic = "force-dynamic";

/** Teto por rodada. Leitura de banco, sem rede — cabe folgado numa instalação real. */
const LIMITE = 500;

/**
 * O que o cron lê de cada conexão: a regra (`CanalParaAvaliar`) e o que o
 * TEXTO precisa — o nome e a rede. Sem o nome, quem tem dois canais lê "este
 * canal" e pensa no principal, que responde normalmente (#4909).
 */
type CanalLido = CanalParaAvaliar & {
  display_name?: string | null;
  phone_number?: string | null;
};

/**
 * Rede social (Instagram, Facebook…) autoriza CONTAS de teste, não números
 * (`ai_test_social_identities`). A lista de redes é a mesma do pré-go-live.
 */
function ehCanalSocial(canal: CanalLido | undefined): boolean {
  const rede = canal?.metadata?.["social_platform"];
  return typeof rede === "string" && REDES_COM_TESTADOR_SOCIAL.includes(rede);
}

/** Como a pessoa reconhece a conexão: o nome dado em Conexões, ou o número. */
function nomeDoCanal(canal: CanalLido): string | null {
  for (const v of [canal.display_name, canal.phone_number]) {
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return null;
}

/** O título diz QUAL canal; sem nome gravado, fica a frase de antes. */
function tituloDoAviso(canal: CanalLido, idioma: Idioma): string {
  const nome = nomeDoCanal(canal);
  if (nome === null) {
    return traduzir("Este canal está em modo de teste — a IA não responde ninguém", idioma);
  }
  return preencher(
    traduzir("O canal «{canal}» está em modo de teste — a IA não responde ninguém nele", idioma),
    { canal: nome },
  );
}

/**
 * A SAÍDA do aviso — o clique que faz a IA responder de verdade (#4909).
 *
 * "Autorize os números de teste ou abra o canal ao público" só resolve quando
 * ALGUÉM responde pelo canal. Num canal sem agente publicado (ou com o agente
 * pausado, ou com o roteador desligado), abrir ao público não faz a IA falar:
 * falta quem fale. Por isso a última frase muda com o motivo — o aviso aponta a
 * ação que resolve AQUELE bloqueio, e não a de outro caso.
 *
 * `sem_testador_autorizado` devolve a frase de antes, byte a byte: é o canal em
 * que há agente no ar (ou roteador ligado), e ali o clique certo é o de sempre.
 */
function saidaDoAviso(canal: CanalLido | undefined, motivo: MotivoDoAviso, idioma: Idioma): string {
  const contas = ehCanalSocial(canal);
  switch (motivo) {
    case "sem_testador_autorizado":
      return traduzir(
        contas
          ? "Em Conexões, autorize as contas de teste ou abra o canal ao público."
          : "Em Conexões, autorize os números de teste ou abra o canal ao público.",
        idioma,
      );
    case "agente_pausado":
      return traduzir(
        contas
          ? "O agente publicado que atende este canal está pausado: em IA › Agentes, retome-o para a IA voltar a responder — autorizar contas de teste não muda isso."
          : "O agente publicado que atende este canal está pausado: em IA › Agentes, retome-o para a IA voltar a responder — autorizar números de teste não muda isso.",
        idioma,
      );
    case "roteador_inativo":
      return traduzir(
        "O roteador deste canal está inativo e nenhum agente publicado responde por ele: em IA › Roteadores, ligue o roteador, ou ligue um agente a este canal.",
        idioma,
      );
    case "sem_agente_no_canal":
      return traduzir(
        contas
          ? "Nenhum agente publicado atende este canal: em IA › Agentes, ligue um agente a ele e publique a versão — autorizar contas de teste ou abrir o canal ao público não faz a IA responder sem um agente no canal."
          : "Nenhum agente publicado atende este canal: em IA › Agentes, ligue um agente a ele e publique a versão — autorizar números de teste ou abrir o canal ao público não faz a IA responder sem um agente no canal.",
        idioma,
      );
  }
}

/**
 * O que o corpo do aviso diz a quem abre a Central. Sem jargão e com a saída.
 * Sai no idioma da organização: a Central mostra o texto como foi gravado.
 * Em rede social a lista é de contas, e mandar "autorizar números" mandaria
 * procurar um campo que aquela conexão não tem.
 *
 * #4909: o corpo nomeia o canal, como o título — é aqui que está a INSTRUÇÃO, e
 * com dois canais "este canal" manda a pessoa para o principal, que responde
 * normalmente. Sem nome gravado, a frase de antes continua valendo. A última
 * frase é um `{saida}`: o diagnóstico acima é o mesmo, mas o clique que resolve
 * depende do motivo, e um canal sem quem responda não se resolve abrindo ao
 * público.
 */
function corpoDoAviso(
  canal: CanalLido | undefined,
  idioma: Idioma,
  motivo: MotivoDoAviso = "sem_testador_autorizado",
): string {
  const social = ehCanalSocial(canal);
  const nome = canal === undefined ? null : nomeDoCanal(canal);
  const texto = social
    ? nome === null
      ? traduzir(
          "Este canal está em modo de teste e não tem nenhuma conta de teste autorizada, então a IA não responde a ninguém nele — as mensagens chegam no Inbox e ficam sem resposta automática. {saida}",
          idioma,
        )
      : traduzir(
          "O canal «{canal}» está em modo de teste e não tem nenhuma conta de teste autorizada, então a IA não responde a ninguém nele — as mensagens chegam no Inbox e ficam sem resposta automática. {saida}",
          idioma,
        )
    : nome === null
      ? traduzir(
          "Este canal está em modo de teste e não tem nenhum número autorizado, então a IA não responde a ninguém nele — as mensagens chegam no Inbox e ficam sem resposta automática. {saida}",
          idioma,
        )
      : traduzir(
          "O canal «{canal}» está em modo de teste e não tem nenhum número autorizado, então a IA não responde a ninguém nele — as mensagens chegam no Inbox e ficam sem resposta automática. {saida}",
          idioma,
        );
  return preencher(texto, { canal: nome ?? "", saida: saidaDoAviso(canal, motivo, idioma) });
}

/** Teto de ids por consulta `.in(...)`: 500 uuids numa URL só estoura o limite. */
const LOTE_DE_IDS = 100;

function emLotes<T>(itens: T[]): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += LOTE_DE_IDS) lotes.push(itens.slice(i, i + LOTE_DE_IDS));
  return lotes;
}

interface VersaoPublicada {
  id: string;
  agent_id: string;
  channel_session_id: string;
}

interface FatosDoAgenteNoCanal {
  id: string;
  archived_at: string | null;
  paused_at: string | null;
  published_version_id: string | null;
}

interface RoteadorDoCanal {
  channel_session_id: string;
  is_active: boolean;
}

/**
 * Quem atende cada canal hoje (#4909, saída 2): a versão PUBLICADA do agente
 * que aponta para a conexão, o estado desse agente e o roteador do canal.
 *
 * O vínculo é o mesmo que o turno usa (`ai_agent_versions.channel_session_id`
 * casado com `ai_agents.published_version_id`), e o estado é o de
 * `estadoDoAgente` — nunca um `if` próprio sobre `paused_at`, que é como as duas
 * réguas se desencontram.
 *
 * `null` = a leitura falhou. Quem chama segue com a régua de antes: o aviso não
 * pode deixar de ser gravado porque uma tabela não respondeu.
 */
async function lerAtendimento(
  admin: ReturnType<typeof createAdminClient>,
  canais: CanalLido[],
  requestId: string,
): Promise<Map<string, AtendimentoDoCanal> | null> {
  const porCanal = new Map<string, AtendimentoDoCanal>();
  if (canais.length === 0) return porCanal;
  const ids = canais.map((c) => c.id);

  try {
    // O roteador: existe (qualquer linha) e está ligado (alguma `is_active`).
    const roteador = new Map<string, boolean>();
    for (const lote of emLotes(ids)) {
      const { data, error } = await admin
        .from("ai_routers")
        .select("channel_session_id, is_active")
        .in("channel_session_id", lote);
      if (error) throw new Error(error.message);
      for (const r of (data ?? []) as RoteadorDoCanal[]) {
        roteador.set(
          r.channel_session_id,
          (roteador.get(r.channel_session_id) ?? false) || r.is_active === true,
        );
      }
    }

    const versoes: VersaoPublicada[] = [];
    for (const lote of emLotes(ids)) {
      const { data, error } = await admin
        .from("ai_agent_versions")
        .select("id, agent_id, channel_session_id")
        .eq("status", "published")
        .in("channel_session_id", lote);
      if (error) throw new Error(error.message);
      versoes.push(...((data ?? []) as VersaoPublicada[]));
    }

    const agentes = new Map<string, FatosDoAgenteNoCanal>();
    const idsDosAgentes = [...new Set(versoes.map((v) => v.agent_id))];
    for (const lote of emLotes(idsDosAgentes)) {
      const { data, error } = await admin
        .from("ai_agents")
        .select("id, archived_at, paused_at, published_version_id")
        .in("id", lote);
      if (error) throw new Error(error.message);
      for (const a of (data ?? []) as FatosDoAgenteNoCanal[]) agentes.set(a.id, a);
    }

    const estadoPorCanal = new Map<string, "no_ar" | "parado">();
    for (const versao of versoes) {
      const agente = agentes.get(versao.agent_id);
      // Só a versão que É o ponteiro publicado do agente atende pelo canal: uma
      // publicação antiga ainda marcada `published` não responde por ninguém.
      if (agente === undefined || agente.published_version_id !== versao.id) continue;
      const estado = estadoDoAgente(agente) === "no_ar" ? "no_ar" : "parado";
      // Basta um agente no ar no canal para ele não estar sem quem responda.
      if (estado === "no_ar" || !estadoPorCanal.has(versao.channel_session_id)) {
        estadoPorCanal.set(versao.channel_session_id, estado);
      }
    }

    for (const canal of canais) {
      porCanal.set(canal.id, {
        agente: estadoPorCanal.get(canal.id) ?? null,
        roteadorAtivo: roteador.has(canal.id) ? (roteador.get(canal.id) ?? false) : null,
      });
    }
  } catch (erro) {
    logger.warn("[canal-mudo-watcher] leitura do atendimento falhou; vale a régua de antes", {
      detail: erro instanceof Error ? erro.message : String(erro),
      requestId,
    });
    return null;
  }

  return porCanal;
}

const MOTIVO_LEGIVEL: Record<MotivoDaResolucao, string> = {
  ganhou_numero: "o canal ganhou número autorizado",
  saiu_do_modo_de_teste: "o canal saiu do modo de teste",
  canal_arquivado: "o canal foi arquivado",
};

const motivoLegivel = (motivo: MotivoDaResolucao, social: boolean): string =>
  social && motivo === "ganhou_numero"
    ? "o canal ganhou conta de teste autorizada"
    : MOTIVO_LEGIVEL[motivo];

interface AvisoAberto {
  id: string;
  ref_id: string | null;
  organization_id?: string | null;
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const agora = new Date();

  // Os avisos abertos vêm ANTES das conexões: eles são a lista do que pode
  // precisar ser fechado, inclusive de canal que sumiu da varredura (arquivado).
  const { data: abertosBruto, error: erroAvisos } = await admin
    .from("agent_inbox_items")
    .select("id, ref_id, organization_id")
    .eq("kind", KIND_CANAL_MUDO)
    .eq("status", "open")
    .limit(LIMITE);

  if (erroAvisos) {
    logger.error("[canal-mudo-watcher] leitura dos avisos falhou", {
      detail: erroAvisos.message,
      requestId,
    });
    return fail("internal_error", erroAvisos.message, 500, { requestId });
  }

  const abertos = new Map<string, AvisoAberto>();
  for (const a of (abertosBruto ?? []) as AvisoAberto[]) {
    if (a.ref_id !== null) abertos.set(a.ref_id, a);
  }

  const { data: canaisBruto, error: erroCanais } = await admin
    .from("channel_sessions")
    .select(
      "id, organization_id, status, archived_at, last_status_change_at, metadata, display_name, phone_number",
    )
    .is("archived_at", null)
    .limit(LIMITE);

  if (erroCanais) {
    logger.error("[canal-mudo-watcher] leitura das conexões falhou", {
      detail: erroCanais.message,
      requestId,
    });
    return fail("internal_error", erroCanais.message, 500, { requestId });
  }

  const canais = (canaisBruto ?? []) as CanalLido[];
  // #4909, saída 2: o motivo do silêncio (agente/roteador). Leitura que falha
  // devolve `null` e o aviso sai com a régua de antes — nunca some por isso.
  const atendimento = await lerAtendimento(admin, canais, requestId);
  let avisados = 0;
  let resolvidos = 0;
  const idiomas = new Map<string, Idioma>();

  const resolver = async (
    aviso: AvisoAberto,
    motivo: MotivoDaResolucao,
    canal?: CanalLido,
  ): Promise<void> => {
    // O motivo legível segue a mesma regra de lista do corpo (número × conta).
    const social = ehCanalSocial(canal);
    const idioma = await idiomaDoAviso(admin, aviso.organization_id, idiomas);
    const { data } = await admin
      .from("agent_inbox_items")
      .update({
        status: "resolved",
        body:
          `${corpoDoAviso(canal, idioma)}\n\n` +
          preencher(traduzir("Resolvido pelo sistema: {motivo}.", idioma), {
            motivo: traduzir(motivoLegivel(motivo, social), idioma),
          }),
      })
      .eq("id", aviso.id)
      // O `status` no filtro é a trava: duas rodadas simultâneas (cron + curl à
      // mão) não fecham o mesmo aviso duas vezes nem inflam a contagem.
      .eq("status", "open")
      .select("id")
      .maybeSingle();
    if (data) resolvidos++;
  };

  for (const canal of canais) {
    const desfecho = avaliarCanal(
      { ...canal, atendimento: atendimento?.get(canal.id) ?? null },
      agora,
    );
    const aberto = abertos.get(canal.id);
    abertos.delete(canal.id);

    if (desfecho.acao === "resolver") {
      if (aberto) await resolver(aberto, desfecho.motivo, canal);
      continue;
    }
    if (desfecho.acao === "aguardar" || aberto) continue;

    const idioma = await idiomaDoAviso(admin, canal.organization_id, idiomas);
    // O diagnóstico é o de sempre; a SAÍDA muda com o bloqueio (#4909) — num
    // canal sem quem responda, autorizar testador não faz a IA falar.
    const corpoDoSilencio = corpoDoAviso(canal, idioma, desfecho.motivo);
    const { data } = await admin
      .from("agent_inbox_items")
      .insert({
        organization_id: canal.organization_id,
        kind: KIND_CANAL_MUDO,
        // `warn`, não `critical`: nada está quebrado, e o canal foi configurado
        // assim de propósito. Crítico aqui gastaria o alarme que a Central
        // reserva para o que já custou dinheiro ou cliente.
        severity: "warn",
        title: tituloDoAviso(canal, idioma),
        body:
          `${corpoDoSilencio}\n\n` +
          preencher(traduzir("Assim há {dias} dia(s).", idioma), { dias: desfecho.diasMudo }),
        ref_kind: "channel_session",
        ref_id: canal.id,
      })
      .select("id")
      .maybeSingle();
    if (data) avisados++;
  }

  // O que sobrou no mapa é aviso cujo canal não apareceu na varredura: ele foi
  // arquivado (o filtro acima) ou apagado. Nos dois casos deixou de ser problema.
  for (const aviso of abertos.values()) await resolver(aviso, "canal_arquivado");

  // Rodada que não abriu nem fechou nada NÃO é mutação e não ocupa linha na
  // auditoria: 365 batidas por ano numa instalação que configurou tudo no
  // primeiro dia seriam 365 linhas dizendo que nada aconteceu.
  if (avisados > 0 || resolvidos > 0) {
    void audit({
      action: "channel.canal_mudo_watcher_run",
      organizationId: null,
      bypassedRls: true,
      metadata: { canais: canais.length, avisados, resolvidos, diasAteAvisar: DIAS_ATE_AVISAR },
      requestId,
    });
  }

  return ok({ canais: canais.length, avisados, resolvidos }, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
