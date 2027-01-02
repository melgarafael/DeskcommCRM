/**
 * Grupos de WhatsApp na inbox: qual grupo de cada número entra no CRM.
 * Spec: docs/superpowers/specs/2026-09-23-grupos-na-inbox-design.md
 *
 * O filtro do WhatsApp é tudo ou nada por número: com pelo menos um grupo ligado ele recebe
 * todos (e a entrada descarta os não escolhidos); desligar o ÚLTIMO volta a ignorar. A troca
 * do filtro precisa ser CONFIRMADA antes de gravar "ligado": nunca fica ligado sem estar.
 *
 * O filtro se AUTOCORRIGE: todo "ligar" confere o filtro (não só o primeiro), e a conexão e a
 * reconexão do número o ressincronizam a partir de `channel_session_groups`
 * (`sincronizarRecebimentoDeGrupos`, em `sincronizar-filtro.ts`). A conferência é barata porque o transporte lê antes
 * e só escreve quando o valor difere — sem escrita e sem reinício de sessão quando já está certo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit as auditReal } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { capabilitiesOf, getAdapter } from "@/lib/channels";
import { resolveSessionRef, CHANNEL_SESSION_REF_COLUMNS, type ChannelSessionRef } from "@/lib/channels/session-ref";
import type { ChannelGroup, ChannelProvider } from "@/lib/channels/types";
import { metadataComLeituraLiberada } from "@/lib/grupos/leitura-de-grupos";
import { lerLigarGruposNovos, metadataComLigarGruposNovos } from "@/lib/grupos/grupos-novos";
import {
  lerControleDeEntradaPorApi,
  metadataComControleDeEntradaPorApi,
} from "@/lib/grupos/entrada-por-api";
import { criarIngestDeGrupoDb, garantirConversaDoGrupo } from "@/lib/grupos/ingest";
import { logger } from "@/lib/logger";

export class GrupoError extends Error {
  constructor(
    public readonly code: "sessao_nao_encontrada" | "canal_sem_grupos" | "filtro_nao_confirmado" | "grupo_desligado",
  ) {
    super(code);
    this.name = "GrupoError";
  }
}

// Aceita o formato atual (`<digitos>@g.us`) e o legado medido no servidor real
// (`<digitos>-<digitos>@g.us`) — a régua não é a forma nova, é a que o WhatsApp
// de verdade envia hoje.
const chatIdDeGrupo = z.string().regex(/^[\d-]+@g\.us$/);

export interface GrupoDoNumero {
  chatId: string;
  subject: string | null;
  enabled: boolean;
  enabledAt: string | null;
  /**
   * O WhatsApp devolveu este grupo agora? `false` = ligado no banco mas o
   * número já saiu dele (ou o grupo sumiu) — um ÓRFÃO. Sem carregar isto na
   * lista, o grupo desaparece da tela assim que `listGroups` para de
   * devolvê-lo, e o botão "desligar" só existe para quem a tela mostra: o
   * grupo fica preso ligado para sempre.
   */
  presente: boolean;
  /**
   * #2729 — a chave POR GRUPO "Permitir que a IA responda neste grupo".
   *
   * Ela só existe dentro de um grupo já LIGADO (a rota recusa `grupo_desligado`
   * para o resto) porque é a segunda de DUAS decisões: entrar na inbox é o que
   * `enabled` faz, e mexe no filtro do WhatsApp; responder é o que esta faz, e
   * é local. O padrão é `false` — o estado de quem nunca tocou em nada continua
   * sendo a IA calada em grupo.
   */
  iaResponde: boolean;
}

interface LinhaDeGrupo {
  group_chat_id: string;
  subject: string | null;
  enabled: boolean;
  enabled_at: string | null;
  /** #2729 — a chave por grupo; `null` nunca vem do banco (`not null`). */
  ia_responde: boolean | null;
}

/**
 * O que a tela da fila grava: a chave da IA NÃO entra aqui. Ela nasce no
 * default da coluna (desligada) e só muda pela `definirIa` — ligar um grupo
 * não pode ligar a IA junto, e desligar não pode desligar (senão re-ligar o
 * grupo silenciosamente apagaria a escolha do operador).
 */
type LinhaDeGravacao = Omit<LinhaDeGrupo, "ia_responde"> & { enabled_by_user_id: string | null };

export interface GruposDb {
  lerSessao(
    org: string,
    sessionId: string,
  ): Promise<{
    provider: ChannelProvider;
    sessionRef: string;
    groupsCapability: "full" | "limited" | "none";
    /**
     * #5849 — o `metadata` da conexão, onde moram as chaves de tela dela
     * (a liberação da leitura, #5365, e a de grupos novos, #5849). Opcional
     * porque as linhas falsas dos testes vizinhos não o trazem, e ausente lê
     * como "nenhuma chave ligada" — o default de sempre.
     */
    metadata?: unknown;
  } | null>;

  listarLinhas(org: string, sessionId: string): Promise<LinhaDeGrupo[]>;
  contarLigados(org: string, sessionId: string): Promise<number>;
  gravarLinha(org: string, sessionId: string, row: LinhaDeGravacao): Promise<{ id: string }>;
  /**
   * #2729 — grava a chave por grupo SEM passar pelo transporte: atualiza só
   * linha LIGADA (um `update ... where enabled = true`). `null` = o grupo não
   * está na fila, e quem chama recusa com `grupo_desligado`.
   */
  definirIa(org: string, sessionId: string, groupChatId: string, valor: boolean): Promise<{ id: string } | null>;
  /**
   * #5365 — registra no CRM que o operador LIBEROU a leitura de grupos desta
   * conexão. `false` = não deu para gravar (a liberação vale agora, mas a
   * próxima (re)conexão pode fechá-la de novo).
   */
  registrarLeituraLiberada(org: string, sessionId: string): Promise<boolean>;
  /** #5365 — desfaz o registro: desligar o ÚLTIMO grupo devolve o número a "ignorar grupos". */
  limparLeituraLiberada(org: string, sessionId: string): Promise<boolean>;
  /**
   * #5849 — grava a chave "Ligar grupos novos automaticamente" no `metadata`
   * da conexão. `false` = não deu para gravar (e a tela diz isso, em vez de
   * mostrar a chave ligada sem estar).
   */
  registrarLigarGruposNovos(org: string, sessionId: string, ligado: boolean): Promise<boolean>;
  /**
   * #6346 (decisão B) — grava a chave "Permitir controle de entrada por API"
   * no `metadata` da conexão. `false` = não deu para gravar (a tela avisa e
   * não mostra a chave ligada). A chave não se liga sozinha: só esta escrita,
   * feita por um Gerente na tela, a muda.
   */
  registrarControleDeEntradaPorApi(org: string, sessionId: string, ligado: boolean): Promise<boolean>;
}


export interface DepsDeGrupos {
  db: GruposDb;
  listGroups(provider: ChannelProvider, sessionRef: string): Promise<ChannelGroup[]>;
  /**
   * O filtro da sessão, só leitura (#5365). Opcional porque nem todo canal
   * expõe config; ausente = "não sei", e "não sei" não vira causa declarada.
   * Pode lançar/rejeitar: quem chama trata como `null`.
   */
  lerFiltroDeGrupos?(
    provider: ChannelProvider,
    sessionRef: string,
  ): Promise<{ ignoreGroups: boolean; storeEnabled: boolean } | null>;
  /**
   * PODE LANÇAR (timeout/rede) mesmo declarando `Promise<boolean>` — o contrato
   * é "eu tento" e a exceção é um resultado, não um bug de tipo. Quem chama
   * (`alternarGrupo`) trata a exceção exatamente como `false`: nada fica ligado
   * sem estar confirmado.
   */
  setGroupIntake(provider: ChannelProvider, sessionRef: string, receive: boolean): Promise<boolean>;
  /**
   * #5849 — traz para a conversa do grupo o que o canal já guardou (a mesma
   * janela do "Trazer conversas antigas"). Chamado ao LIGAR um grupo, manual
   * ou pela chave do número. OPCIONAL, e a ausência é de propósito: a tela de
   * grupos não pode depender do acervo para ligar nada — pior caso, o grupo
   * entra na inbox e o histórico fica para a próxima ligação. Nunca lança:
   * falha do acervo é resultado (`erro`), não exceção do gesto.
   */
  trazerAcervoDoGrupo?(e: {
    organizationId: string;
    channelSessionId: string;
    sessionRef: string;
    groupChatId: string;
  }): Promise<{ gravadas: number; repetidas: number; truncado: boolean; erro: string | null }>;
  /**
   * #2103 — o grupo LIGADO ganha contato + conversa na inbox no ato de ligar.
   *
   * A aba Grupos lista CONVERSAS de grupo, e até aqui a conversa só nascia na
   * primeira mensagem: um grupo silencioso (ou cujo acervo o canal não
   * devolveu) ficava LIGADO e invisível — o relato da issue. A criação é a
   * mesma da primeira mensagem e é IDEMPOTENTE (os uniques de `contacts` e de
   * `conversations` recusam a segunda; ver `garantirConversaDoGrupo`), então
   * ligar de novo não duplica linha.
   *
   * `null` = não deu (grupo desligado, leitura/escrita falhou). Falha aqui
   * NÃO derruba o gesto: o grupo já está ligado no WhatsApp e no CRM, e o pior
   * caso é a aba continuar como antes — nunca "ligou e não ligou".
   */
  garantirConversaDoGrupo(e: {
    organizationId: string;
    channelSessionId: string;
    groupChatId: string;
    quando: string;
  }): Promise<{ contactId: string; conversationId: string } | null>;

  audit(entry: {
    action: string;
    organizationId: string;
    actorUserId: string;
    resourceId: string;
    requestId: string;
    metadata: Record<string, unknown>;
  }): Promise<void>;
  agora(): Date;
}

async function sessaoComGrupos(deps: DepsDeGrupos, org: string, sessionId: string) {
  const s = await deps.db.lerSessao(org, sessionId);
  if (!s) throw new GrupoError("sessao_nao_encontrada");
  if (s.groupsCapability === "none") throw new GrupoError("canal_sem_grupos");
  return s;
}

/** O que a rota declara quando a lista vem vazia e a sessão explica o vazio. */
export interface CausaDoVazioDeGrupos {
  codigo: "ignore_groups_ligado";
  mensagem: string;
  passos: string[];
  doc: string;
}

/**
 * O conserto é do CLIENTE, no canal — o CRM não desliga `ignore.groups` por
 * conta própria: esse filtro decide se o número recebe mensagem de grupo, e
 * mudá-lo sem ninguém pedir trocaria um vazio explicado por um fluxo de
 * mensagem que não foi autorizado. O passo a passo está no doc.
 *
 * O endereço é o CAMINHO dentro do repositório, não uma URL absoluta: o host
 * de quem hospeda o código não viaja no bundle (catraca de host de terceiro,
 * `tests/unit/branding.test.ts` — o #266 foi exatamente um endereço de fora
 * que embarcou na imagem). Quem mostra o caminho é a tela; a instalação que
 * publica o doc num endereço próprio pode mandar a URL em `doc` pelo `meta`.
 */
export const DOC_DO_CONSERTO_DE_GRUPOS = "docs/grupos-vazio-ignore-groups.md";

/**
 * A HIPÓTESE, e escrita como hipótese (#5365, ponto 1 do mantenedor).
 *
 * O gatilho é `ignore.groups` LIGADO **e** o acervo (`store.enabled`) ligado:
 * só `ignore.groups` não esconde grupo nenhum — ele é o estado padrão de toda
 * sessão e para onde ela volta enquanto nenhum grupo está ligado (ver
 * `sincronizar-filtro.ts`), então usá-lo sozinho fazia um número que realmente
 * não está em grupo nenhum ler "não é que o número não esteja em grupo nenhum":
 * a mesma afirmação sem medição, no sentido oposto.
 *
 * E o texto não afirma o que ninguém mediu: a combinação PODE esconder os
 * grupos (a issue mediu o `groups/count = 0` com ela, não a causa dentro do
 * canal). Por isso "pode estar escondendo", e por isso o vazio continua sem
 * conclusão sobre a participação do número.
 */
const CAUSA_IGNORE_GROUPS: CausaDoVazioDeGrupos = {
  codigo: "ignore_groups_ligado",
  mensagem:
    "A sessão deste número está com ignore.groups ligado e com o acervo do histórico ativo: essa combinação pode estar escondendo os grupos. A lista veio vazia, mas isso não mede se o número está em algum grupo.",
  passos: [
    'Clique em "Liberar a leitura de grupos" aqui na aba: o CRM abre o filtro desta conexão e registra a decisão, para a próxima conexão não fechá-lo de novo.',
    'Se a lista continuar vazia, clique em "Atualizar lista". Se ainda não vier nada, desligue o "Guardar o histórico" no canal e atualize de novo.',
  ],
  doc: DOC_DO_CONSERTO_DE_GRUPOS,
};

async function montarListaDeGrupos(
  deps: DepsDeGrupos,
  e: { organizationId: string; channelSessionId: string },
  s: Awaited<ReturnType<typeof sessaoComGrupos>>,
): Promise<GrupoDoNumero[]> {
  const [doCanal, gravados] = await Promise.all([
    deps.listGroups(s.provider, s.sessionRef),
    deps.db.listarLinhas(e.organizationId, e.channelSessionId),
  ]);
  const porId = new Map(gravados.map((l) => [l.group_chat_id, l]));
  const daLista = doCanal.map((g) => {
    const l = porId.get(g.chatId);
    porId.delete(g.chatId); // o que sobrar no Map depois disto é órfão.
    return {
      chatId: g.chatId,
      subject: g.subject ?? l?.subject ?? null,
      enabled: l?.enabled ?? false,
      enabledAt: l?.enabled_at ?? null,
      presente: true,
      // #2729: `l?.ia_responde ?? false` — grupo sem linha não tem como ter
      // a chave ligada, e `false` é o default da coluna (0653).
      iaResponde: l?.ia_responde === true,
    };
  });
  // Órfãos: LIGADOS no banco, mas o WhatsApp não devolveu mais (o número saiu
  // do grupo, ou o grupo deixou de existir). Uma linha desligada que sumiu não
  // precisa aparecer — não há nada para desligar; uma linha LIGADA que sumiu
  // precisa, senão ela nunca mais pode ser desligada pela tela.
  const orfaos = [...porId.values()]
    .filter((l) => l.enabled)
    .map((l) => ({
      chatId: l.group_chat_id,
      subject: l.subject,
      enabled: l.enabled,
      enabledAt: l.enabled_at,
      presente: false,
      // Órfão LIGADO traz a chave junto: a IA pode estar respondendo num grupo
      // que o número deixou, e a tela tem de poder calá-la.
      iaResponde: l.ia_responde === true,
    }));
  return [...daLista, ...orfaos];
}

export async function listarGruposDoNumero(
  deps: DepsDeGrupos,
  e: { organizationId: string; channelSessionId: string },
): Promise<GrupoDoNumero[]> {
  const s = await sessaoComGrupos(deps, e.organizationId, e.channelSessionId);
  return montarListaDeGrupos(deps, e, s);
}

/**
 * A lista + a CAUSA do vazio, quando a causa é conhecida.
 *
 * A tela não pode concluir "este número não está em grupo nenhum" a partir de
 * uma lista vazia: com `ignore.groups` ligado o canal devolve vazio mesmo com o
 * número em grupos (#5365). Aqui a causa é LIDA da sessão; se a leitura falhar
 * (`null`), não se declara nada — o vazio continua vazio, sem culpado inventado.
 *
 * O gatilho exige os DOIS fatores (`ignoreGroups` **e** `storeEnabled`): só o
 * filtro é o estado padrão de toda sessão, e declará-lo sozinho trocaria a
 * afirmação falsa "não está em grupo nenhum" por outra igualmente sem medição.
 */
export async function listarGruposComCausa(
  deps: DepsDeGrupos,
  e: { organizationId: string; channelSessionId: string },
): Promise<{
  grupos: GrupoDoNumero[];
  causa: CausaDoVazioDeGrupos | null;
  ligarGruposNovos: boolean;
  controleDeEntradaPorApi: boolean;
}> {
  const s = await sessaoComGrupos(deps, e.organizationId, e.channelSessionId);
  const grupos = await montarListaDeGrupos(deps, e, s);
  // #5849 — a chave por NÚMERO vai junto na lista: é o que a tela precisa para
  // desenhar a chave ligada ou desligada sem uma segunda leitura.
  const ligarGruposNovos = lerLigarGruposNovos(s.metadata);
  // #6346 (decisão B) — a mesma régua para o interruptor por NÚMERO do
  // controle de entrada por API: a tela desenha as duas chaves sem leitura extra.
  const controleDeEntradaPorApi = lerControleDeEntradaPorApi(s.metadata);
  const lerFiltro = deps.lerFiltroDeGrupos;
  if (grupos.length > 0 || !lerFiltro) {
    return { grupos, causa: null, ligarGruposNovos, controleDeEntradaPorApi };
  }
  const estado = await lerFiltro(s.provider, s.sessionRef).catch(() => null);
  if (estado?.ignoreGroups !== true || estado.storeEnabled !== true) {
    return { grupos, causa: null, ligarGruposNovos, controleDeEntradaPorApi };
  }
  return {
    grupos,
    causa: { ...CAUSA_IGNORE_GROUPS, passos: [...CAUSA_IGNORE_GROUPS.passos] },
    ligarGruposNovos,
    controleDeEntradaPorApi,
  };
}

/**
 * #5365 — "Liberar a leitura de grupos": a AÇÃO da própria aba.
 *
 * Duas coisas, nesta ordem: (1) abrir o filtro no transporte e exigir
 * confirmação — nada é registrado se o canal não confirmar, senão a tela diria
 * "liberado" sem estar; (2) registrar a decisão no CRM (`channel_sessions`
 * `metadata`, jsonb, sem migration), porque a (re)conexão ressincroniza o
 * filtro a partir de `channel_session_groups` e, com zero grupos ligados, o
 * voltaria para `true` — o passo "reinicie a sessão" desfaria o conserto.
 *
 * O registro falhando NÃO desfaz a liberação: ela vale agora, e o resultado diz
 * que não ficou registrada para a tela avisar que a próxima conexão pode
 * bloquear de novo.
 */
export async function liberarLeituraDeGrupos(
  deps: DepsDeGrupos,
  e: { organizationId: string; channelSessionId: string; actorUserId: string; requestId: string },
): Promise<{ leitura_liberada: true; registrada_no_crm: boolean }> {
  const s = await sessaoComGrupos(deps, e.organizationId, e.channelSessionId);
  let confirmou: boolean;
  try {
    confirmou = await deps.setGroupIntake(s.provider, s.sessionRef, true);
  } catch {
    confirmou = false;
  }
  if (!confirmou) throw new GrupoError("filtro_nao_confirmado");

  let registradaNoCrm = false;
  try {
    registradaNoCrm = await deps.db.registrarLeituraLiberada(e.organizationId, e.channelSessionId);
  } catch (err) {
    registradaNoCrm = false;
    logger.warn("grupos: não deu para registrar a liberação da leitura no CRM", {
      organizationId: e.organizationId,
      channelSessionId: e.channelSessionId,
      causa: err instanceof Error ? err.message : String(err),
    });
  }
  if (!registradaNoCrm) {
    logger.warn("grupos: a liberação da leitura vale agora, mas não ficou registrada no CRM", {
      organizationId: e.organizationId,
      channelSessionId: e.channelSessionId,
    });
  }

  await deps.audit({
    action: "channel.groups_intake_released",
    organizationId: e.organizationId,
    actorUserId: e.actorUserId,
    resourceId: e.channelSessionId,
    requestId: e.requestId,
    metadata: {
      channel_session_id: e.channelSessionId,
      filtro_confirmado: true,
      registrada_no_crm: registradaNoCrm,
    },
  });
  return { leitura_liberada: true, registrada_no_crm: registradaNoCrm };
}

/**
 * Concorrência: dois gestores trocando o MESMO número ao mesmo tempo não têm
 * trava (não há transação através do PostgREST). Não precisa: todo LIGAR
 * reconfere o filtro (idempotente no transporte — lê antes, escreve só se
 * difere), e o DESLIGAR decide pelo que já está gravado. Um intercalamento
 * ruim é corrigido pelo próximo ligar ou pela próxima (re)conexão do número.
 */
export async function alternarGrupo(
  deps: DepsDeGrupos,
  e: {
    organizationId: string;
    channelSessionId: string;
    groupChatId: string;
    subject: string | null;
    ligar: boolean;
    actorUserId: string;
    requestId: string;
  },
): Promise<{ enabled: boolean }> {
  chatIdDeGrupo.parse(e.groupChatId);
  const s = await sessaoComGrupos(deps, e.organizationId, e.channelSessionId);

  if (e.ligar) return ligarGrupo(deps, s, e);
  return desligarGrupo(deps, s, e);
}

type SessaoComGrupos = Awaited<ReturnType<typeof sessaoComGrupos>>;
interface AlternarInput {
  organizationId: string;
  channelSessionId: string;
  groupChatId: string;
  subject: string | null;
  actorUserId: string;
  requestId: string;
}

/**
 * LIGAR: confirma o filtro ANTES de gravar — nunca fica "ligado" no banco sem
 * estar ligado de verdade no WhatsApp (invariante do serviço).
 *
 * O filtro é conferido em TODO ligar, não só no primeiro. Antes, com outro
 * grupo já ligado o filtro não era tocado — e um filtro que derivou (sessão
 * recriada depois de arquivar, volume do provedor perdido) nunca mais se curava:
 * o banco dizia "ligado" e nenhuma mensagem de grupo chegava. A conferência
 * não custa reinício de sessão: o transporte só escreve quando o valor
 * atual difere.
 */
async function ligarGrupo(deps: DepsDeGrupos, s: SessaoComGrupos, e: AlternarInput): Promise<{ enabled: boolean }> {
  // `setGroupIntake` pode LANÇAR (timeout, rede) em vez de resolver `false` —
  // as duas coisas significam a mesma coisa aqui: sem confirmação, nada liga.
  let confirmou: boolean;
  try {
    confirmou = await deps.setGroupIntake(s.provider, s.sessionRef, true);
  } catch {
    confirmou = false;
  }
  if (!confirmou) throw new GrupoError("filtro_nao_confirmado");
  const agora = deps.agora().toISOString();
  const row = await deps.db.gravarLinha(e.organizationId, e.channelSessionId, {
    group_chat_id: e.groupChatId,
    subject: e.subject,
    enabled: true,
    enabled_at: agora,
    enabled_by_user_id: e.actorUserId,
  });
  await deps.audit({
    action: "channel.group_enabled",
    organizationId: e.organizationId,
    actorUserId: e.actorUserId,
    resourceId: row.id,
    requestId: e.requestId,
    metadata: { channel_session_id: e.channelSessionId, group_chat_id: e.groupChatId, filtro_confirmado: true },
  });
  // ── #2103 — a conversa do grupo, ANTES da primeira mensagem ──────────────
  //
  // A aba Grupos lista conversas; um grupo LIGADO sem conversa era invisível
  // até a primeira mensagem (e para sempre, num grupo silencioso). Depois da
  // auditoria do "ligar", porque o gesto já aconteceu; antes do acervo, porque
  // é a conversa que o acervo vai preencher. Falha NÃO sobe: o grupo já está
  // ligado no WhatsApp e no CRM, e devolver erro faria a tela dizer que não
  // ligou quando ligou.
  try {
    await deps.garantirConversaDoGrupo({
      organizationId: e.organizationId,
      channelSessionId: e.channelSessionId,
      groupChatId: e.groupChatId,
      quando: agora,
    });
  } catch (err) {
    logger.warn("grupos: o grupo ligou, mas a conversa dele não foi criada na inbox", {
      organizationId: e.organizationId,
      channelSessionId: e.channelSessionId,
      groupChatId: e.groupChatId,
      causa: err instanceof Error ? err.message : String(err),
    });
  }
  // ── #5849 — o acervo do canal, DEPOIS de o grupo estar ligado ────────────
  //
  // Depois, e não antes: o acervo grava pelo caminho da mensagem de grupo, que
  // só escreve em grupo LIGADO (`grupoLigado`). Ligar e trazer o histórico são
  // um gesto só para quem clica, mas o segundo não pode desfazer o primeiro —
  // por isso a falha do acervo NÃO sobe: o grupo já está ligado, e devolver
  // erro faria a tela dizer que não ligou. Repetição não entra duas vezes
  // (`external_id`), então ligar de novo é seguro.
  const acervoDoGrupo = deps.trazerAcervoDoGrupo;
  if (acervoDoGrupo) {
    try {
      const acervo = await acervoDoGrupo({
        organizationId: e.organizationId,
        channelSessionId: e.channelSessionId,
        sessionRef: s.sessionRef,
        groupChatId: e.groupChatId,
      });
      if (acervo.erro) {
        logger.warn("grupos: o grupo ligou, mas o acervo do canal não veio", {
          organizationId: e.organizationId,
          channelSessionId: e.channelSessionId,
          groupChatId: e.groupChatId,
          gravadas: acervo.gravadas,
          causa: acervo.erro,
        });
      }
    } catch (err) {
      logger.warn("grupos: o grupo ligou, mas o acervo do canal falhou", {
        organizationId: e.organizationId,
        channelSessionId: e.channelSessionId,
        groupChatId: e.groupChatId,
        causa: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { enabled: true };
}

/**
 * DESLIGAR: grava a linha PRIMEIRO, e só DEPOIS decide o filtro pela
 * contagem já gravada (I1). Duas razões, uma escrita:
 *
 *  - Escrita antes: se `gravarLinha` falhar, o erro sobe puro e o WhatsApp
 *    nunca foi tocado — não existe mais o caminho em que o filtro desliga e a
 *    linha fica presa "ligada" porque a escrita quebrou depois.
 *  - Recontar DEPOIS da escrita (em vez de excluir o alvo da contagem ANTES)
 *    resolve o bug de C1 de graça: desligar um grupo que já estava desligado
 *    é idempotente na escrita, e a recontagem seguinte reflete o estado REAL
 *    (outro grupo ainda ligado não some da conta) — sem precisar perguntar
 *    "o alvo já estava ligado?" à parte.
 *
 * Se a recontagem apontar zero ligados, tenta desligar o filtro. Uma falha
 * AQUI (recusa ou exceção) NÃO sobe para quem chamou: a linha já está
 * correta (o grupo está desligado no banco), e deixar o filtro ligado é a
 * direção segura — o ingest descarta mensagem de grupo não escolhido de
 * qualquer forma, então o pior efeito é barulho a mais, nunca vazamento. A
 * falha vira log estruturado e entra no metadata da auditoria, para dar para
 * achar depois.
 */
async function desligarGrupo(deps: DepsDeGrupos, s: SessaoComGrupos, e: AlternarInput): Promise<{ enabled: boolean }> {
  const row = await deps.db.gravarLinha(e.organizationId, e.channelSessionId, {
    group_chat_id: e.groupChatId,
    subject: e.subject,
    enabled: false,
    enabled_at: null,
    enabled_by_user_id: null,
  });
  let restantes: number | null = null;
  let motivoFalhaDoFiltro: string | null = null;
  try {
    restantes = await deps.db.contarLigados(e.organizationId, e.channelSessionId);
  } catch (err) {
    motivoFalhaDoFiltro = err instanceof Error ? err.message : String(err);
    logger.warn("grupos: não deu para conferir quantos grupos continuam ligados", {
      organizationId: e.organizationId,
      channelSessionId: e.channelSessionId,
      groupChatId: e.groupChatId,
      causa: motivoFalhaDoFiltro,
    });
  }
  // #5849 — com "Ligar grupos novos automaticamente" ligada, o filtro é o que
  // deixa o grupo novo chegar: fechá-lo no último desligado deixaria a chave
  // ligada na tela e muda até a próxima reconexão.
  const precisaDesligarFiltro = restantes === 0 && !lerLigarGruposNovos(s.metadata);
  let filtroDesligado: boolean | null = null;
  if (precisaDesligarFiltro) {
    try {
      filtroDesligado = await deps.setGroupIntake(s.provider, s.sessionRef, false);
      if (!filtroDesligado) motivoFalhaDoFiltro = "recusado_pelo_whatsapp";
    } catch (err) {
      filtroDesligado = false;
      motivoFalhaDoFiltro = err instanceof Error ? err.message : String(err);
    }
    if (!filtroDesligado) {
      logger.warn("grupos: não deu para desligar o filtro de recebimento depois de desligar o último grupo", {
        organizationId: e.organizationId,
        channelSessionId: e.channelSessionId,
        groupChatId: e.groupChatId,
        causa: motivoFalhaDoFiltro,
      });
    }
  }
  // #5365 — o último grupo desligado desfaz também a LIBERAÇÃO da leitura
  // registrada pela aba: sem isso a liberação seria chave de mão única (o filtro
  // fecha agora e a próxima (re)conexão o reabriria), sem caminho na tela para
  // fechá-lo. Falhar aqui não sobe: a linha já está no estado correto e o pior
  // efeito é o filtro continuar aberto, que é a direção segura.
  let liberacaoLimpa: boolean | null = null;
  if (precisaDesligarFiltro) {
    try {
      liberacaoLimpa = await deps.db.limparLeituraLiberada(e.organizationId, e.channelSessionId);
    } catch (err) {
      liberacaoLimpa = false;
      logger.warn("grupos: não deu para desfazer a liberação da leitura depois de desligar o último grupo", {
        organizationId: e.organizationId,
        channelSessionId: e.channelSessionId,
        causa: err instanceof Error ? err.message : String(err),
      });
    }
  }
  await deps.audit({
    action: "channel.group_disabled",
    organizationId: e.organizationId,
    actorUserId: e.actorUserId,
    resourceId: row.id,
    requestId: e.requestId,
    metadata: {
      channel_session_id: e.channelSessionId,
      group_chat_id: e.groupChatId,
      filtro_trocado: precisaDesligarFiltro,
      filtro_desligado: filtroDesligado,
      motivo_falha_do_filtro: motivoFalhaDoFiltro,
      liberacao_da_leitura_limpa: liberacaoLimpa,
    },
  });
  return { enabled: false };
}

/**
 * #2729 — a segunda chave, POR GRUPO: "Permitir que a IA responda neste grupo".
 *
 * Ela é o oposto de `alternarGrupo` em tudo o que importa:
 *
 *  - NÃO mexe no transporte. Não há filtro a confirmar, não há sessão a
 *    reiniciar, não há contagem a recontar: é uma preferência nossa, não do
 *    WhatsApp. Por isso não há confirmação de volume na tela — ligar um grupo
 *    muda o que o número RECEBE; ligar a IA muda quem RESPONDE, só nos
 *    grupos já recebidos.
 *  - só existe para grupo LIGADO. Sem linha na fila não há mensagem nossa na
 *    inbox, logo não há nada para a IA responder — liberar seria uma chave que
 *    não liga nada, e uma chave que não liga nada é mentira na tela.
 *  - não zera nem renasce com ligar/desligar o grupo (`LinhaDeGravacao`): a
 *    escolha do operador sobrevive a uma reconexão do número.
 *
 * As proteções de envio (janela de 24h, ritmo, teto diário, silêncio
 * pós-handoff, elegibilidade) continuam valendo: elas moram no turno, depois
 * desta decisão, e nada aqui as contorna.
 */
export async function definirIaDoGrupo(
  deps: DepsDeGrupos,
  e: {
    organizationId: string;
    channelSessionId: string;
    groupChatId: string;
    iaResponde: boolean;
    actorUserId: string;
    requestId: string;
  },
): Promise<{ ia_responde: boolean }> {
  chatIdDeGrupo.parse(e.groupChatId);
  await sessaoComGrupos(deps, e.organizationId, e.channelSessionId);

  const row = await deps.db.definirIa(e.organizationId, e.channelSessionId, e.groupChatId, e.iaResponde);
  if (!row) throw new GrupoError("grupo_desligado");
  await deps.audit({
    action: e.iaResponde ? "channel.group_ai_enabled" : "channel.group_ai_disabled",
    organizationId: e.organizationId,
    actorUserId: e.actorUserId,
    resourceId: row.id,
    requestId: e.requestId,
    metadata: {
      channel_session_id: e.channelSessionId,
      group_chat_id: e.groupChatId,
      ia_responde: e.iaResponde,
    },
  });
  return { ia_responde: e.iaResponde };
}

/**
 * #5849 — a chave por NÚMERO "Ligar grupos novos automaticamente".
 *
 * Três coisas, nesta ordem:
 *
 *  1. grava a decisão no `metadata` da conexão (`channel_sessions.metadata`,
 *     a mesma casa da liberação da leitura da #5365) — é ela que a entrada lê
 *     ao receber a primeira mensagem de um grupo sem linha;
 *  2. LIGANDO, abre o filtro do canal e exige confirmação. Sem isto a chave
 *     seria uma promessa vazia no caso mais comum: com zero grupos ligados o
 *     número está com `ignore.groups` fechado e nenhuma mensagem de grupo
 *     chegaria para a entrada abrir — o primeiro grupo novo só apareceria no
 *     dia em que alguém ligasse um grupo à mão;
 *  3. audita com ator HUMANO (a chave é uma decisão dele). A abertura de cada
 *     grupo que ela causar é auditada à parte, como ação do sistema, na
 *     entrada (`lib/grupos/ingest.ts`).
 *
 * DESLIGAR não mexe no filtro: os grupos que já entraram continuam ligados, e
 * é o desligar do ÚLTIMO deles que devolve o número a "ignorar grupos" — a
 * mesma regra de sempre (`desligarGrupo`).
 */
export async function definirLigarGruposNovos(
  deps: DepsDeGrupos,
  e: {
    organizationId: string;
    channelSessionId: string;
    ligado: boolean;
    actorUserId: string;
    requestId: string;
  },
): Promise<{ ligar_grupos_novos: boolean; registrado: boolean }> {
  const s = await sessaoComGrupos(deps, e.organizationId, e.channelSessionId);

  if (e.ligado) {
    // Mesma régua de `ligarGrupo`: sem confirmação do canal, nada é gravado —
    // a chave ligada com o filtro fechado não ligaria grupo nenhum.
    let confirmou: boolean;
    try {
      confirmou = await deps.setGroupIntake(s.provider, s.sessionRef, true);
    } catch {
      confirmou = false;
    }
    if (!confirmou) throw new GrupoError("filtro_nao_confirmado");
  }

  const registrado = await deps.db.registrarLigarGruposNovos(e.organizationId, e.channelSessionId, e.ligado);
  if (!registrado) {
    logger.warn("grupos: a chave de grupos novos não ficou gravada no CRM", {
      organizationId: e.organizationId,
      channelSessionId: e.channelSessionId,
      ligado: e.ligado,
    });
  }
  // DESLIGANDO com zero grupos ligados, o número volta a "ignorar grupos" —
  // a mesma direção de `desligarGrupo`. Falha aqui não sobe: a chave já está
  // desligada no CRM, e o pior efeito de o filtro ficar aberto é barulho que a
  // entrada descarta.
  let filtroFechado: boolean | null = null;
  if (!e.ligado) {
    try {
      if ((await deps.db.contarLigados(e.organizationId, e.channelSessionId)) === 0) {
        filtroFechado = await deps.setGroupIntake(s.provider, s.sessionRef, false);
      }
    } catch (err) {
      filtroFechado = false;
      logger.warn("grupos: não deu para fechar o filtro ao desligar a chave de grupos novos", {
        organizationId: e.organizationId,
        channelSessionId: e.channelSessionId,
        causa: err instanceof Error ? err.message : String(err),
      });
    }
  }
  await deps.audit({
    action: e.ligado ? "channel.groups_auto_enabled" : "channel.groups_auto_disabled",
    organizationId: e.organizationId,
    actorUserId: e.actorUserId,
    resourceId: e.channelSessionId,
    requestId: e.requestId,
    metadata: {
      channel_session_id: e.channelSessionId,
      ligar_grupos_novos: e.ligado,
      filtro_confirmado: e.ligado,
      filtro_fechado: filtroFechado,
      registrado_no_crm: registrado,
    },
  });
  return { ligar_grupos_novos: e.ligado, registrado };
}

/**
 * #6346 (decisão B) — o interruptor por NÚMERO "Permitir controle de entrada
 * por API".
 *
 * Não fala com o WhatsApp: a decisão vale para as rotas de entrada em grupo
 * chamadas por token `dsk_…` deste número, e é lida no domínio a cada gesto.
 * Grava no `metadata` da conexão (jsonb, sem migration), preservando as outras
 * chaves. A chave nasce AUSENTE = desligada; só um Gerente em Conexões › Grupos
 * a liga, e nenhum caminho automático a liga. Auditada com ator humano.
 */
export async function definirControleDeEntradaPorApi(
  deps: DepsDeGrupos,
  e: {
    organizationId: string;
    channelSessionId: string;
    ligado: boolean;
    actorUserId: string;
    requestId: string;
  },
): Promise<{ controle_de_entrada_por_api: boolean; registrado: boolean }> {
  await sessaoComGrupos(deps, e.organizationId, e.channelSessionId);
  const registrado = await deps.db.registrarControleDeEntradaPorApi(
    e.organizationId,
    e.channelSessionId,
    e.ligado,
  );
  if (!registrado) {
    logger.warn("grupos: o interruptor de controle de entrada por API não ficou gravado no CRM", {
      organizationId: e.organizationId,
      channelSessionId: e.channelSessionId,
      ligado: e.ligado,
    });
  }
  await deps.audit({
    action: "channel.group_api_control_changed",
    organizationId: e.organizationId,
    actorUserId: e.actorUserId,
    resourceId: e.channelSessionId,
    requestId: e.requestId,
    metadata: {
      channel_session_id: e.channelSessionId,
      controle_de_entrada_por_api: e.ligado,
      registrado_no_crm: registrado,
    },
  });
  return { controle_de_entrada_por_api: e.ligado, registrado };
}

/**
 * #5365 — a liberação mora em `channel_sessions.metadata` (jsonb, JÁ existente:
 * um booleano de tela não paga migration, mesma casa da opção da #999). A
 * escrita é de UMA chave, com as outras relidas e devolvidas como estavam; sem
 * RPC não há escrita atômica de chave em jsonb. `organization_id` no WHERE é a
 * régua de tenancy de todo o serviço: id de conexão de outra empresa escrito no
 * corpo da requisição não alcança linha nenhuma.
 */
async function trocarLiberacaoDaLeitura(
  admin: SupabaseClient,
  org: string,
  sessionId: string,
  liberada: boolean,
): Promise<boolean> {
  return gravarMetadataDaSessao(admin, org, sessionId, (metadata) => metadataComLeituraLiberada(metadata, liberada));
}

/**
 * #5849 — leitura-modifica-escrita de UMA chave do `metadata` da conexão, sem
 * RPC (não há escrita atômica de chave em jsonb). A chave que não foi pedida
 * volta como estava: quem grava a chave de grupos novos não apaga a liberação
 * da leitura, e vice-versa.
 */
async function gravarMetadataDaSessao(
  admin: SupabaseClient,
  org: string,
  sessionId: string,
  troca: (metadata: unknown) => Record<string, unknown>,
): Promise<boolean> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("metadata")
    .eq("organization_id", org)
    .eq("id", sessionId)
    .maybeSingle();
  if (error || !data) return false;
  const metadata = troca((data as { metadata?: unknown }).metadata);
  const { error: erroAoGravar } = await admin
    .from("channel_sessions")
    .update({ metadata })
    .eq("organization_id", org)
    .eq("id", sessionId)
    .select("id")
    .maybeSingle();
  return !erroAoGravar;
}


/** Dependências reais. `admin` é service role: TODA consulta filtra `organization_id`. */
export function criarDepsDeGrupos(admin: SupabaseClient): DepsDeGrupos {
  return {
    db: {
      async lerSessao(org, sessionId) {
        const { data } = await admin
          .from("channel_sessions")
          .select(`id, metadata, ${CHANNEL_SESSION_REF_COLUMNS}`)
          .eq("organization_id", org)
          .eq("id", sessionId)
          .maybeSingle();
        if (!data) return null;
        const ref = data as unknown as ChannelSessionRef & { provider: ChannelProvider; metadata?: unknown };
        return {
          provider: ref.provider,
          sessionRef: resolveSessionRef(ref),
          groupsCapability: capabilitiesOf(ref.provider).groups,
          metadata: ref.metadata,
        };
      },
      async listarLinhas(org, sessionId) {
        const { data } = await admin
          .from("channel_session_groups")
          .select("group_chat_id, subject, enabled, enabled_at, ia_responde")
          .eq("organization_id", org)
          .eq("channel_session_id", sessionId);
        return (data ?? []) as LinhaDeGrupo[];
      },
      async contarLigados(org, sessionId) {
        const { count, error } = await admin
          .from("channel_session_groups")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", org)
          .eq("channel_session_id", sessionId)
          .eq("enabled", true);
        if (error || typeof count !== "number") {
          throw new Error(error?.message ?? "Group count unavailable");
        }
        return count;
      },
      async gravarLinha(org, sessionId, row) {
        const { data, error } = await admin
          .from("channel_session_groups")
          .upsert({ organization_id: org, channel_session_id: sessionId, ...row }, { onConflict: "organization_id,channel_session_id,group_chat_id" })
          .select("id")
          .single();
        if (error) throw error;
        return data as { id: string };
      },
      async definirIa(org, sessionId, groupChatId, valor) {
        // O `enabled = true` no WHERE é o que faz a atualização devolver
        // `null` para grupo FORA da fila (sem linha, ou linha desligada) — é a
        // régua do banco por trás do `grupo_desligado` (#2729). A coluna não
        // nasce no upsert da tela (`LinhaDeGravacao`): ligar o grupo não liga
        // a IA junto, e desligar não a apaga.
        const { data, error } = await admin
          .from("channel_session_groups")
          .update({ ia_responde: valor })
          .eq("organization_id", org)
          .eq("channel_session_id", sessionId)
          .eq("group_chat_id", groupChatId)
          .eq("enabled", true)
          .select("id")
          .maybeSingle();
        if (error) throw error;
        return data as { id: string } | null;
      },
      async registrarLeituraLiberada(org, sessionId) {
        return trocarLiberacaoDaLeitura(admin, org, sessionId, true);
      },
      async limparLeituraLiberada(org, sessionId) {
        return trocarLiberacaoDaLeitura(admin, org, sessionId, false);
      },
      async registrarLigarGruposNovos(org, sessionId, ligado) {
        return gravarMetadataDaSessao(admin, org, sessionId, (metadata) =>
          metadataComLigarGruposNovos(metadata, ligado),
        );
      },
      async registrarControleDeEntradaPorApi(org, sessionId, ligado) {
        return gravarMetadataDaSessao(admin, org, sessionId, (metadata) =>
          metadataComControleDeEntradaPorApi(metadata, ligado),
        );
      },
    },

    async listGroups(provider, sessionRef) {
      const adapter = getAdapter(provider);
      if (!adapter.listGroups) throw new GrupoError("canal_sem_grupos");
      return adapter.listGroups({ sessionRef });
    },
    async setGroupIntake(provider, sessionRef, receive) {
      const adapter = getAdapter(provider);
      return adapter.setGroupIntake ? adapter.setGroupIntake({ sessionRef, receive }) : false;
    },
    async lerFiltroDeGrupos(provider, sessionRef) {
      const adapter = getAdapter(provider);
      return adapter.lerFiltroDeGrupos ? adapter.lerFiltroDeGrupos({ sessionRef }) : null;
    },
    async garantirConversaDoGrupo(e) {
      // #2103 — a criação é a MESMA da primeira mensagem de grupo: as duas
      // implementações (`criarContatoDoGrupo`/`criarConversaDoGrupo`) reusam
      // `uq_contacts_grupo` e o unique de `conversations`, então repetir o
      // gesto devolve a MESMA linha. O import é estático de propósito: ao
      // contrário do acervo, este caminho roda no clique de ligar (frio) e é
      // a régua que a mensagem ao vivo também usa.
      return garantirConversaDoGrupo(criarIngestDeGrupoDb(admin), e);
    },
    async trazerAcervoDoGrupo(e) {
      // #5849 — o acervo pelo caminho de sempre: o cliente do canal que já
      // existe e a gravação pela entrada da mensagem de grupo. Import aqui
      // dentro porque `lib/channels/historico/acervo-de-grupo.ts` importa os
      // leitores de payload do ingresso do canal, que é caminho quente de
      // webhook: este módulo não paga esse grafo no carregamento.
      const { criarDepsDoAcervo, trazerAcervoDoGrupo } = await import("@/lib/channels/historico/acervo-de-grupo");
      const r = await trazerAcervoDoGrupo(criarDepsDoAcervo(admin), e);
      return { gravadas: r.gravadas, repetidas: r.repetidas, truncado: r.truncado, erro: r.erro };
    },
    async audit(entry) {
      await auditReal({
        action: entry.action as AuditAction,
        organizationId: entry.organizationId,
        actorUserId: entry.actorUserId,
        resourceType: "channel_session_group",
        resourceId: entry.resourceId,
        requestId: entry.requestId,
        metadata: entry.metadata,
      });
    },
    agora: () => new Date(),
  };
}
