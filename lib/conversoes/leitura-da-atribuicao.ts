/**
 * Ler o clique que identifica a conversão. O Google usa o retrato capturado
 * no nascimento do negócio; a Meta conserva o primeiro toque do contato.
 *
 * A 0164 (`lib/leads/atribuicao-de-anuncio.ts`) ESTAMPA a atribuição no contato,
 * com guarda de primeiro toque e merge atômico no banco. Este arquivo é o
 * primeiro consumidor dela: até aqui o dado era só de escrita.
 *
 * Não reaproveito o tipo `AtribuicaoDeAnuncio` daquele módulo de propósito. Ele
 * é o formato de ESCRITA e carrega `bruto` — o payload inteiro de onde o dado
 * saiu, que existe para ser prova e pode ter qualquer tamanho. Quem vai enviar
 * precisa de três campos, e arrastar o payload cru para dentro do caminho de
 * envio só criaria chance de ele vazar para um log ou para o fio.
 */
import {
  lerIdentificadoresGoogle,
  type IdentificadoresGoogle,
} from "@/lib/plataformas-de-anuncio/google/identificadores";
import { idDaContaGoogle } from "@/lib/plataformas-de-anuncio/google/metadados-da-campanha";
import { ehOrigemGoogleSemClique } from "@/lib/plataformas-de-anuncio/google/origem-sem-clique";
import { fbcDoCliqueDaPagina } from "@/lib/plataformas-de-anuncio/meta/fbc";
import type { SupabaseClient } from "@supabase/supabase-js";

import { contatoRestringido } from "@/lib/cadencias/guarda-do-contato";
import { logger } from "@/lib/logger";
import { RETENCAO_IDENTIDADE_DO_CLIQUE_DIAS_PADRAO } from "@/lib/retencao/politica";
import type { DadosDoContato } from "./identificadores-do-envio";

import { ehPlataformaConhecida } from "@/lib/plataformas-de-anuncio/registry";
import type { PlataformaDeAnuncio } from "@/lib/plataformas-de-anuncio/types";

export interface AtribuicaoParaEnvio {
  plataforma: PlataformaDeAnuncio;
  /** `ad_source_id` — o clique que abriu a conversa: `ctwa_clid` ou o `fbclid`/`gclid` do formulário. */
  cliqueDeOrigem: string;
  telefone: string | null;
  /**
   * Presente quando o clique veio de uma PÁGINA (formulário ou link de WhatsApp
   * do site): a identidade que a plataforma casa é o `fbc`/`fbp` do navegador,
   * e não o `ctwa_clid` da conversa. Vem de `source_metadata`:
   *  - no formulário (`ad_click_source: "site"` com `ad_platform !== "site"`,
   *    #2317), as duas chaves são o que o formulário mandou;
   *  - no lead que veio pelo link da página (#5190, #5391), leva o cookie
   *    `_fbc` original do Pixel capturado no clique quando válido e compatível
   *    com o `fbclid` (C10/C13), ou o `fbc` remontado pela estampa a partir do
   *    `fbclid` e da hora do clique (`lib/plataformas-de-anuncio/meta/fbc.ts`).
   *    O `_fbp` válido vai como está — sem checagem de compatibilidade com o
   *    `fbclid` — e pode sair junto do `fbc` remontado.
   */
  identidadeDoNavegador?: { fbc: string | null; fbp: string | null };
  /**
   * Os dados do contato que os identificadores escolhidos pela etapa podem
   * usar (#5391). Contato restringido (anonimizado, bloqueado, pessoal ou que recusou
   * marketing) leva SÓ o telefone em `dadosDoContato` e, no lead da página fora
   * do formulário (a exceção do formulário só vale quando
   * `ad_click_source === "site"` e `ad_platform !== "site"` — se
   * `ad_platform === "site"`, a ficha passou pela estampa do link), não envia
   * nenhum dos dois cookies (`_fbc`/`_fbp`) em `identidadeDoNavegador`: o `fbp`
   * vira `null` e o `fbc` é sempre remontado a partir do `fbclid` com
   * `origem_capturada_em` (`fbcDoCliqueDaPagina`, nunca o cookie gravado; `null`
   * sem `fbclid`, com `fbclid` inválido ou de 200 caracteres). Para contatos
   * restringidos estampados entre a #5190 e a 4a via `[ref:]` com `fbclid`,
   * isso troca o horário do `fbc` de `cliqueEm` para `origem_capturada_em`
   * (Opção A: sem alterar a estampa nem criar campo novo em `source_metadata`).
   * O formulário (`#2317`) e o contato não restringido ficam como estavam —
   * estender a guarda ao telefone ou ao formulário mudaria um envio que já
   * existe e é decisão do mantenedor, declarada no PR.
   */
  dadosDoContato?: DadosDoContato;
  identificadoresGoogle?: IdentificadoresGoogle;
  /** Customer ID estampado junto com o clique que será enviado. */
  contaGoogleDoClique?: string;
  /** Compatibilidade anterior ao snapshot; o consumidor ainda precisa provar uma única conta. */
  googleDoContatoLegado?: true;
}

export type LeituraDeAtribuicao =
  | { temAtribuicao: true; atribuicao: AtribuicaoParaEnvio }
  | {
      temAtribuicao: false;
      motivo:
        | "sem_contato"
        | "sem_atribuicao"
        | "plataforma_desconhecida"
        | "origem_google_do_negocio_ausente";
    };

/** Purchase conserva o contrato Meta, mas não atribui uma recompra Google ao primeiro toque do contato. */
export async function lerAtribuicaoDaVenda(
  admin: SupabaseClient,
  organizationId: string,
  contactId: string | null,
  negocio: { source_metadata?: unknown },
): Promise<LeituraDeAtribuicao> {
  return lerAtribuicao(admin, organizationId, contactId, negocio, true);
}

/**
 * ⚠️ FILTRA `organization_id` MESMO TENDO O ID DO CONTATO. O chamador é um
 * worker com client service-role, que bypassa RLS: um `contact_id` de outra
 * organização (por dado corrompido ou por bug de quem monta o evento) leria o
 * telefone e o clique de um terceiro e reportaria a venda na conta de anúncios
 * errada. O mesmo padrão de `encerraDemanda`, e pelo mesmo motivo.
 */
export async function lerAtribuicao(
  admin: SupabaseClient,
  organizationId: string,
  contactId: string | null,
  negocioDaEtapaGoogle?: { source_metadata?: unknown },
  venda = false,
): Promise<LeituraDeAtribuicao> {
  if (!contactId) return { temAtribuicao: false, motivo: "sem_contato" };

  const { data: linha, error } = await admin
    .from("contacts")
    .select(
      negocioDaEtapaGoogle && !venda
        ? "phone_number, name, email, birthdate, zip_code, city, state, is_anonymized, is_blocked, is_personal, consent"
        : "phone_number, name, email, birthdate, zip_code, city, state, is_anonymized, is_blocked, is_personal, consent, source_metadata",
    )
    .eq("id", contactId)
    .eq("organization_id", organizationId)
    .maybeSingle<{
      phone_number: string | null;
      name?: string | null;
      email?: string | null;
      birthdate?: string | null;
      zip_code?: string | null;
      city?: string | null;
      state?: string | null;
      is_anonymized?: boolean;
      is_blocked?: boolean;
      is_personal?: boolean;
      consent?: unknown;
      source_metadata?: unknown;
    }>();

  if (error) throw new Error("Não foi possível ler a origem do contato.");
  if (!linha) return { temAtribuicao: false, motivo: "sem_contato" };
  const metadataDoNegocio = negocioDaEtapaGoogle?.source_metadata;
  let metadata = negocioDaEtapaGoogle ? metadataDoNegocio : linha.source_metadata;
  let googleDoContatoLegado = false;
  if (venda) {
    const origemDoNegocio = registroDeMetadata(metadata);
    const origemDoContato = registroDeMetadata(linha.source_metadata);
    if (origemDoNegocio.ad_platform !== "google_ads") {
      if (origemDoContato.ad_platform === "google_ads") {
        // Este JSON também guarda dados operacionais (canal, movimentação de
        // funil). Só um carimbo de origem impede a compatibilidade legada.
        if (
          ["ad_platform", "ad_source_id", "utm_source", "google_customer_id"].some((chave) => {
            const valor = origemDoNegocio[chave];
            return typeof valor === "string" ? valor.trim() !== "" : valor != null;
          })
        )
          return { temAtribuicao: false, motivo: "origem_google_do_negocio_ausente" };
        googleDoContatoLegado = true;
      }
      metadata = linha.source_metadata;
    }
  }
  const meta =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};

  // Origem DEDUZIDA pelo horário do clique (`lib/leads/origem-por-horario.ts`)
  // é palpite: serve para a ficha e para o relatório, nunca para conversão. A
  // estampa dela grava `ad_platform: "site"` com as UTMs do clique, e sem esta
  // guarda um `utm_source` da Meta mandaria a venda de quem talvez nem tenha
  // visto o anúncio (#5190). É a mesma regra que deixa o clique do Google fora
  // da dedução: conversão não se manda por palpite.
  if (meta.origem_inferida_por === "horario") {
    return { temAtribuicao: false, motivo: "sem_atribuicao" };
  }

  const clique = typeof meta.ad_source_id === "string" ? meta.ad_source_id.trim() : "";
  const telefone = linha.phone_number ? linha.phone_number.replace(/\D/g, "") || null : null;

  const fbcGravado =
    typeof meta.fbc === "string" && meta.fbc.trim() !== "" ? meta.fbc.trim() : null;
  // A estampa da página grava o `fbc` junto do `fbclid` (`estamparOrigemDaPagina`).
  // Quem foi estampado ANTES disso (#5190) tem só o `fbclid`: o `fbc` é montado
  // aqui com `origem_capturada_em`, a hora em que a mensagem com o código foi
  // lida, que é a mais próxima do clique que aquele contato guarda. Nunca com a
  // hora da venda. `fbclid` que pode ter sido cortado em 200 e origem deduzida
  // pelo horário ficam sem `fbc` e seguem só com o telefone.
  const fbcRemontado =
    meta.origem_inferida_por === "horario"
      ? null
      : fbcDoCliqueDaPagina(
          meta.fbclid,
          typeof meta.origem_capturada_em === "string" ? meta.origem_capturada_em : null,
        );
  const fbc = fbcGravado ?? fbcRemontado;
  const fbp = typeof meta.fbp === "string" && meta.fbp.trim() !== "" ? meta.fbp.trim() : null;
  const restringido = contatoRestringido(linha);

  // Origem Google sem clique (#6272): navegador apagou `gclid`/`gbraid`/`wbraid`,
  // mas o sufixo da campanha ainda diz que o lead veio do Google. Só sinais
  // explícitos do sufixo valem (`google_campaign_id`/`google_adgroup_id`/
  // `google_ad_id` ou `utm_source=google` + `utm_medium=cpc`); origem deduzida
  // por horário e `google_customer_id`/`utm_source` sozinhos ficam de fora. Na
  // venda, o negócio (lead) manda: o primeiro toque Google do contato não
  // atribui recompra — a queda para o contato só vale quando o lead não tem
  // carimbo Google e o contato não é o legado de clique.
  const metaDoNegocio = registroDeMetadata(metadataDoNegocio);
  const origemGoogleSemCliqueDe = (
    origem: Record<string, unknown>,
  ): Record<string, unknown> | null => {
    if (origem.origem_inferida_por === "horario") return null;
    const plataforma =
      typeof origem.ad_platform === "string" ? origem.ad_platform.trim().toLowerCase() : null;
    if (plataforma !== null && plataforma !== "google_ads" && plataforma !== "site") return null;
    return ehOrigemGoogleSemClique(origem) ? origem : null;
  };
  const origemGoogleSemClique = clique
    ? null
    : venda
      ? (origemGoogleSemCliqueDe(metaDoNegocio) ??
        (googleDoContatoLegado ? null : origemGoogleSemCliqueDe(meta)))
      : origemGoogleSemCliqueDe(meta);
  const googleSemClique = origemGoogleSemClique !== null;

  // Origem Google NÃO cai no ramo da Meta mesmo que a estampa tenha
  // `ad_click_source: "site"`: o ramo de página reporta com `fbc`/`fbp` e é
  // exclusivo da Meta (#6272).
  const daPagina =
    !googleSemClique &&
    meta.ad_platform !== "google_ads" &&
    (meta.ad_click_source === "site" ||
      (!clique && meta.ad_platform === "site" && utmDaMeta(meta.utm_source)));

  // O retrato que acompanha a atribuição. Só o ramo Meta de página/ref (não
  // restringido) lê IP e navegador em par do clique casado mais recente com
  // identidade em `meta_ads_click_refs` (sem cópia em `source_metadata`); CTWA
  // e Google não mudam. Sem nenhum clique com identidade, permanece o que
  // estiver em `source_metadata` quando uma integração já os grava. Ausentes
  // não viram hash de string vazia.
  const montarDadosDoContato = (
    identidadeDoClique?: LeituraDaIdentidadeDoClique,
  ): DadosDoContato => {
    if (restringido) return { telefone };
    const ip =
      identidadeDoClique?.ok === false
        ? null
        : identidadeDoClique?.encontrada
          ? identidadeDoClique.ip
          : texto(meta.client_ip_address);
    const userAgent =
      identidadeDoClique?.ok === false
        ? null
        : identidadeDoClique?.encontrada
          ? identidadeDoClique.userAgent
          : texto(meta.client_user_agent);
    return {
      telefone,
      email: linha.email ?? null,
      nome: linha.name ?? null,
      nascimento: linha.birthdate ?? null,
      // Endereço do contato (#5391): o `zp`/`ct`/`st` da Meta só existe se a
      // leitura trouxer estas três colunas — sem elas o campo nunca sai.
      cep: linha.zip_code ?? null,
      cidade: linha.city ?? null,
      estado: linha.state ?? null,
      idContato: contactId,
      ip,
      userAgent,
      fbc,
      fbp,
    };
  };

  // Quem chegou pela PÁGINA é reportado SEM clique — o `ctwa_clid` é o formato
  // do anúncio clique-pro-WhatsApp e não descreve este lead. Dois casos, um
  // caminho só:
  //
  //  - a origem de site que a `main` já trata (link com UTM da Meta, sem
  //    clique): a pessoa veio de um anúncio que levou à página, e a venda é
  //    reportada pelo telefone;
  //  - o FORMULÁRIO (#2317), marcado com `ad_click_source: "site"` na captura:
  //    o clique veio da landing page, não de uma conversa, e a identidade é o
  //    `fbc`/`fbp` do navegador, que segue junto para o transporte.
  //
  // O `cliqueDeOrigem` vazio é o que troca a identidade no transporte — é ele
  // que faz o evento sair `system_generated` com `fbc`/`fbp` em vez de
  // `business_messaging` com `ctwa_clid`.
  if (daPagina) {
    // A guarda cobre os dois cookies novos da página (#5391, C18/C22): a
    // exceção do formulário (#2317) só vale quando `ad_click_source === "site"`
    // E `ad_platform !== "site"` — se `ad_platform === "site"`, a ficha passou
    // pela estampa do link (mesmo que já tivesse herdado `ad_click_source` de
    // um pré-cadastro) e entra na guarda. Para contato restringido fora do
    // formulário, nenhum dos dois cookies sai: o `fbc` enviado é sempre o
    // remontado a partir do `fbclid` com `origem_capturada_em` (nunca
    // `meta.fbc`; `null` sem `fbclid`, com `fbclid` inválido ou de 200
    // caracteres). Para contatos restringidos estampados entre a #5190 e a 4a
    // via `[ref:]` com `fbclid`, isso troca o horário do `fbc` de `cliqueEm`
    // para `origem_capturada_em` (Opção A: sem alterar a estampa nem criar
    // campo novo em `source_metadata`). Formulário e contato não restringido
    // ficam como estavam — estender é decisão do mantenedor.
    const ehFormulario = meta.ad_click_source === "site" && meta.ad_platform !== "site";
    const restringidoDaPagina = restringido && !ehFormulario;
    const fbcDoEnvio = restringidoDaPagina ? fbcRemontado : fbc;
    const fbpDoEnvio = restringidoDaPagina ? null : fbp;
    const identidadeDoClique = restringido
      ? undefined
      : await lerIdentidadeDoClique(admin, organizationId, contactId);
    return {
      temAtribuicao: true,
      atribuicao: {
        plataforma: "meta_ads",
        cliqueDeOrigem: "",
        telefone,
        dadosDoContato: montarDadosDoContato(identidadeDoClique),
        ...(fbcDoEnvio || fbpDoEnvio
          ? { identidadeDoNavegador: { fbc: fbcDoEnvio, fbp: fbpDoEnvio } }
          : {}),
      },
    };
  }

  // Sem clique, só uma origem Google explícita pelo sufixo é reportável — e o
  // envio usa o telefone em hash, sem inventar adIdentifiers (o mesmo formato
  // do lead de página da Meta). Sem esse sinal, o comportamento antigo fica.
  // Contato restringido (anonimizado, bloqueado, pessoal ou que recusou
  // marketing) fica fora deste envio NOVO: sem clique, o telefone é a única
  // identidade que o liga ao anúncio. Ele cai no `sem_atribuicao` de antes.
  if (origemGoogleSemClique && !restringido) {
    const conta = idDaContaGoogle.safeParse(origemGoogleSemClique.google_customer_id).data;
    return {
      temAtribuicao: true,
      atribuicao: {
        plataforma: "google_ads",
        ...(conta ? { contaGoogleDoClique: conta } : {}),
        cliqueDeOrigem: "",
        telefone,
        dadosDoContato: montarDadosDoContato(),
      },
    };
  }

  // Sem o clique não há atribuição utilizável: é ele que liga a venda ao anúncio.
  // Ter `ad_platform` sem `ad_source_id` acontece quando o payload trouxe o
  // referral sem o identificador — a 0164 grava os dois como vieram.
  if (!clique) return { temAtribuicao: false, motivo: "sem_atribuicao" };

  // Plataforma que não está no vocabulário significa dado gravado por uma versão
  // futura (ou corrompido). Recusar explicitamente é melhor que assumir a Meta e
  // reportar a venda na conta errada.
  if (!ehPlataformaConhecida(meta.ad_platform)) {
    return { temAtribuicao: false, motivo: "plataforma_desconhecida" };
  }

  const bruto =
    meta.ad_raw && typeof meta.ad_raw === "object" ? (meta.ad_raw as Record<string, unknown>) : {};
  const ids =
    meta.ad_platform === "google_ads"
      ? lerIdentificadoresGoogle(bruto.click_identifiers ?? { gclid: clique })
      : null;
  if (meta.ad_platform === "google_ads" && !ids)
    return { temAtribuicao: false, motivo: "sem_atribuicao" };
  if (negocioDaEtapaGoogle && ids && clique !== (ids.gclid ?? ids.gbraid ?? ids.wbraid))
    return { temAtribuicao: false, motivo: "sem_atribuicao" };
  const conta = ids ? idDaContaGoogle.safeParse(meta.google_customer_id).data : undefined;

  return {
    temAtribuicao: true,
    atribuicao: {
      plataforma: meta.ad_platform,
      ...(ids ? { identificadoresGoogle: ids } : {}),
      ...(conta ? { contaGoogleDoClique: conta } : {}),
      ...(googleDoContatoLegado ? { googleDoContatoLegado: true as const } : {}),
      cliqueDeOrigem: clique,
      // Só dígitos: a plataforma exige E.164 sem `+` nem separadores ANTES do
      // hash. Normalizar depois do hash seria tarde — o hash já estaria errado.
      telefone,
      dadosDoContato: montarDadosDoContato(),
    },
  };
}

/** Com uma única conta, o destino pode ser a gerente e o clique vir da conta filha. */
export async function motivoDeContaDaEtapaGoogle(
  admin: SupabaseClient,
  organizationId: string,
  contaDoClique: string | undefined,
  contaDeDestino: string | undefined,
  destinoExplicito = false,
) {
  const destino = idDaContaGoogle.safeParse(contaDeDestino).data;
  if (!destino) return "credencial_incompleta";
  if (contaDoClique === destino) return null;
  if (destinoExplicito)
    return contaDoClique ? "conta_google_do_clique_divergente" : "conta_google_do_clique_ausente";

  if (!(await haOutraContaGoogle(admin, organizationId, destino))) return null;
  return contaDoClique ? "conta_google_do_clique_divergente" : "conta_google_do_clique_ausente";
}

/** Todas as contas configuradas contam, inclusive destinos pausados. */
export async function haOutraContaGoogle(
  admin: SupabaseClient,
  organizationId: string,
  destino: string,
): Promise<boolean> {
  const { data: outraConta, error } = await admin
    .from("google_ads_reporting_accounts")
    .select("customer_id")
    .eq("organization_id", organizationId)
    .neq("customer_id", destino)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error("Não foi possível verificar as contas de relatório do Google Ads.");
  if (outraConta) return true;
  for (const tabela of [
    "google_ads_conversion_rules",
    "google_ads_purchase_destinations",
  ] as const) {
    const { data, error: erroDestino } = await admin
      .from(tabela)
      .select("google_customer_id")
      .eq("organization_id", organizationId)
      .neq("google_customer_id", destino)
      .limit(1)
      .maybeSingle();
    if (erroDestino) throw new Error("Não foi possível verificar os destinos do Google Ads.");
    if (data) return true;
  }
  return false;
}

function registroDeMetadata(metadata: unknown): Record<string, unknown> {
  return metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : {};
}

function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() !== "" ? valor.trim() : null;
}

type LeituraDaIdentidadeDoClique =
  | { ok: true; encontrada: true; ip: string | null; userAgent: string | null }
  | { ok: true; encontrada: false }
  | { ok: false };

/**
 * Lê IP e navegador em par do clique casado mais recente com identidade em
 * `meta_ads_click_refs` (#5391, fatia 4b).
 *
 * - Filtra por `organization_id` (service role bypassa RLS), `contact_id`,
 *   `matched_at is not null` (deixando de fora cliques apenas reservados pela
 *   inferência por horário), `created_at` dentro de
 *   `RETENCAO_IDENTIDADE_DO_CLIQUE_DIAS_PADRAO` dias (um clique vencido que o
 *   cron ainda não redigiu nunca sai à Meta) e pelo menos um entre IP ou
 *   navegador preenchido.
 * - Ordena por `matched_at desc, created_at desc, id desc` e lê só 1 linha: os
 *   dois campos saem sempre do mesmo clique, sem completar o ausente pela ficha.
 * - Erro de leitura não derruba o envio e nunca registra IP ou navegador no log.
 */
async function lerIdentidadeDoClique(
  admin: SupabaseClient,
  organizationId: string,
  contactId: string,
): Promise<LeituraDaIdentidadeDoClique> {
  try {
    const criadoDesde = new Date(
      Date.now() - RETENCAO_IDENTIDADE_DO_CLIQUE_DIAS_PADRAO * 24 * 60 * 60 * 1000,
    ).toISOString();
    const { data, error } = await admin
      .from("meta_ads_click_refs")
      .select("client_ip_address, client_user_agent")
      .eq("organization_id", organizationId)
      .eq("contact_id", contactId)
      .not("matched_at", "is", null)
      .gte("created_at", criadoDesde)
      .or("client_ip_address.not.is.null,client_user_agent.not.is.null")
      .order("matched_at", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle<{
        client_ip_address: unknown;
        client_user_agent: string | null;
      }>();

    if (error) {
      logger.warn("[conversoes.atribuicao] leitura da identidade do clique falhou", {
        organizationId,
        contactId,
        codigo: error.code ?? null,
      });
      return { ok: false };
    }

    if (!data) return { ok: true, encontrada: false };

    const ip = texto(data.client_ip_address);
    const userAgent = texto(data.client_user_agent);
    if (ip === null && userAgent === null) return { ok: true, encontrada: false };

    return { ok: true, encontrada: true, ip, userAgent };
  } catch {
    logger.warn("[conversoes.atribuicao] leitura da identidade do clique falhou", {
      organizationId,
      contactId,
    });
    return { ok: false };
  }
}

/**
 * Os `utm_source` que significam "anúncio da Meta". Lista fechada e explícita:
 * quem monta o link escolhe o texto, e casar por "contém face" pegaria
 * `facebook_organico` e mandaria venda orgânica para a conta de anúncios.
 *
 * `an`, `th` e `msg` são o que a Meta escreve quando o link do anúncio usa
 * `utm_source={{site_source_name}}` e a entrega sai pela Audience Network, pelo
 * Threads ou pelo Messenger (`fb` e `ig` são os outros dois valores da mesma
 * macro). Sem eles, o lead da página que clicou num anúncio entregue nessas
 * posições caía em `sem_atribuicao` (#5190). Continuam sendo valores exatos,
 * nunca prefixo.
 */
export const UTM_SOURCES_DA_META: ReadonlySet<string> = new Set([
  "meta",
  "facebook",
  "fb",
  "instagram",
  "ig",
  "an",
  "th",
  "msg",
]);

function utmDaMeta(valor: unknown): boolean {
  return typeof valor === "string" && UTM_SOURCES_DA_META.has(valor.trim().toLowerCase());
}
