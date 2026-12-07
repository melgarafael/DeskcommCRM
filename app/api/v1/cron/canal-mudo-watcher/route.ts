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
  type CanalParaAvaliar,
  type MotivoDaResolucao,
} from "@/lib/channels/canal-mudo";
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
 * O que o corpo do aviso diz a quem abre a Central. Sem jargão e com a saída.
 * Sai no idioma da organização: a Central mostra o texto como foi gravado.
 * Em rede social a lista é de contas, e mandar "autorizar números" mandaria
 * procurar um campo que aquela conexão não tem.
 */
function corpoDoAviso(canal: CanalLido | undefined, idioma: Idioma): string {
  const social = ehCanalSocial(canal);
  // #4909: o corpo nomeia o canal, como o título. É aqui que está a INSTRUÇÃO —
  // e, com dois canais, "este canal" manda a pessoa para o principal, que
  // responde normalmente. Sem nome gravado, a frase de antes continua valendo.
  const nome = canal === undefined ? null : nomeDoCanal(canal);
  if (social) {
    return nome === null
      ? traduzir(
          "Este canal está em modo de teste e não tem nenhuma conta de teste autorizada, então a IA não responde a ninguém nele — as mensagens chegam no Inbox e ficam sem resposta automática. Em Conexões, autorize as contas de teste ou abra o canal ao público.",
          idioma,
        )
      : preencher(
          traduzir(
            "O canal «{canal}» está em modo de teste e não tem nenhuma conta de teste autorizada, então a IA não responde a ninguém nele — as mensagens chegam no Inbox e ficam sem resposta automática. Em Conexões, autorize as contas de teste ou abra o canal ao público.",
            idioma,
          ),
          { canal: nome },
        );
  }
  return nome === null
    ? traduzir(
        "Este canal está em modo de teste e não tem nenhum número autorizado, então a IA não responde a ninguém nele — as mensagens chegam no Inbox e ficam sem resposta automática. Em Conexões, autorize os números de teste ou abra o canal ao público.",
        idioma,
      )
    : preencher(
        traduzir(
          "O canal «{canal}» está em modo de teste e não tem nenhum número autorizado, então a IA não responde a ninguém nele — as mensagens chegam no Inbox e ficam sem resposta automática. Em Conexões, autorize os números de teste ou abra o canal ao público.",
          idioma,
        ),
        { canal: nome },
      );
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
    const desfecho = avaliarCanal(canal, agora);
    const aberto = abertos.get(canal.id);
    abertos.delete(canal.id);

    if (desfecho.acao === "resolver") {
      if (aberto) await resolver(aberto, desfecho.motivo, canal);
      continue;
    }
    if (desfecho.acao === "aguardar" || aberto) continue;

    const idioma = await idiomaDoAviso(admin, canal.organization_id, idiomas);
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
          `${corpoDoAviso(canal, idioma)}\n\n` +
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
