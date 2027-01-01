/**
 * SINCRONIZAR E A RÉGUA EM AÇÃO (spec da cobrança do revendedor §3.2, §7c, §7d).
 *
 * O ÚNICO lugar que grava `estado`, `vencida_desde`, `relida_em` e
 * `link_de_pagamento`, e que suspende ou reativa por cobrança. Regras:
 *   - o provedor é lido FORA de qualquer transação ou lock (anti-pattern 9);
 *   - a leitura é gravada por compare-and-set em `relida_em`: sinal e cron
 *     podem reler ao mesmo tempo, e a leitura mais velha perde — nunca apaga a
 *     mais nova;
 *   - leitura que falha grava só `ultimo_erro`: o estado fica intacto, e a
 *     régua não roda sobre ele (com o provedor fora, nada é suspenso);
 *   - a régua age só por funções SQL idempotentes, e o aviso nasce junto com o
 *     item da Central (`fn_cobranca_registrar_aviso`); o e-mail vem depois,
 *     melhor esforço.
 * O `service_role` ignora RLS: toda cadeia filtra `organization_id`, que vem do
 * evento, da rodada do cron ou da sessão — nunca de um corpo de requisição.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { invalidarOrg } from "@/lib/auth/cache-curto";
import { textoDoAviso, type PrimeiraCobranca, type TextoDoAviso } from "@/lib/cobranca/avisos";
import { toleranciaDias } from "@/lib/cobranca/configuracao";
import { primeiroPagamentoConfirmado, primeiroPagamentoPendente } from "@/lib/cobranca/contratacao";
import { enviarAvisoAosAdmins } from "@/lib/cobranca/emails";
import { aplicarLeitura } from "@/lib/cobranca/estado";
import { SEM_TROCA } from "@/lib/cobranca/prorata";
import { adaptador as adaptadorPadrao } from "@/lib/cobranca/provedores";
import {
  ErroDoProvedor,
  paraErroDeLeitura,
  type AdaptadorDeCobranca,
  type ProvedorDeCobranca,
  type Situacao,
} from "@/lib/cobranca/provedores/contrato";
import { decidirRegua, type AcaoDaRegua } from "@/lib/cobranca/regua";
import type { AvisoDaRegua, ErroDeLeitura, EstadoDaAssinatura, Moeda } from "@/lib/cobranca/vocabulario";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import type { TipoDeSuspensao } from "@/lib/organizacao/operante";

export interface DependenciasDaCobranca {
  adaptador?: (id: ProvedorDeCobranca) => AdaptadorDeCobranca;
  agora?: () => Date;
  tolerancia?: () => Promise<number>;
  enviarAviso?: typeof enviarAvisoAosAdmins;
}

export type ResultadoDaSincronizacao =
  | { tipo: "isenta" }
  | { tipo: "sem_provedor"; acao: AcaoDaRegua["tipo"] }
  | { tipo: "aplicada"; estado: EstadoDaAssinatura; mudou: boolean; acao: AcaoDaRegua["tipo"] }
  | { tipo: "descartada" }
  | { tipo: "falhou"; erro: ErroDeLeitura; transitorio: boolean };

const COLUNAS =
  "organization_id, plano_id, plano_agendado_id, estado, trial_ate, provedor, provedor_cliente_id, provedor_assinatura_id, " +
  "vencida_desde, proximo_vencimento, cancela_no_fim, prazo_extra_ate, ultimo_aviso, ultimo_aviso_em, relida_em, " +
  "link_de_pagamento, assinaturas_vivas, checkout_url, checkout_expira_em, checkout_sessao_id, periodo_pago_desde, " +
  "plano_troca_pendente_id, troca_id, troca_status, troca_pagamento_ref, troca_reserva_ate, pagamento_inicial_pendente, updated_at";

interface Linha {
  checkout_url: string | null;
  checkout_expira_em: string | null;
  checkout_sessao_id: string | null;
  periodo_pago_desde: string | null;
  plano_troca_pendente_id: string | null;
  troca_id: string | null;
  troca_status: string | null;
  troca_pagamento_ref: string | null;
  /** Com a troca `aguardando_pagamento`: o fim do período em que o ajuste foi calculado. */
  troca_reserva_ate: string | null;
  pagamento_inicial_pendente: boolean;
  organization_id: string;
  plano_id: string;
  plano_agendado_id: string | null;
  estado: EstadoDaAssinatura;
  trial_ate: string | null;
  provedor: ProvedorDeCobranca | null;
  provedor_cliente_id: string | null;
  provedor_assinatura_id: string | null;
  vencida_desde: string | null;
  proximo_vencimento: string | null;
  cancela_no_fim: boolean;
  prazo_extra_ate: string | null;
  ultimo_aviso: AvisoDaRegua | null;
  ultimo_aviso_em: string | null;
  relida_em: string | null;
  link_de_pagamento: string | null;
  assinaturas_vivas: number;
  /** Carimbado pelo gatilho `fn_touch_updated_at` em TODA escrita: é a versão da linha. */
  updated_at: string;
}

const SUSPENSAO_DE_COBRANCA: TipoDeSuspensao = "cobranca";
const MOTIVO_DA_SUSPENSAO = "Falta de pagamento";
const emData = (v: string | null | undefined) => (v == null ? null : new Date(v));
const emTexto = (d: Date | null) => (d === null ? null : d.toISOString());

async function lerLinha(admin: SupabaseClient, orgId: string): Promise<Linha | null> {
  const { data, error } = await admin.from("cobranca_assinaturas").select(COLUNAS).eq("organization_id", orgId).maybeSingle();
  if (error) throw new Error(`cobranca: leitura da assinatura falhou (${error.code ?? "sem_codigo"})`);
  return (data as Linha | null) ?? null;
}

function auditar(action: AuditAction, orgId: string, metadata: Record<string, unknown>): void {
  void audit({
    action,
    actorUserId: null,
    organizationId: orgId,
    bypassedRls: true,
    resourceType: "cobranca_assinatura",
    resourceId: orgId,
    metadata,
  });
}

export async function sincronizar(
  admin: SupabaseClient,
  orgId: string,
  deps: DependenciasDaCobranca = {},
): Promise<ResultadoDaSincronizacao> {
  const agora = deps.agora ?? (() => new Date());
  let primeira = await lerLinha(admin, orgId);
  if (!primeira) return { tipo: "isenta" };
  if (primeira.provedor === null || primeira.provedor_cliente_id === null) {
    return { tipo: "sem_provedor", acao: await aplicarRegua(admin, orgId, deps) };
  }
  const provedor = primeira.provedor;
  const cliente = primeira.provedor_cliente_id;

  // A cobrança do upgrade é uma sessão avulsa. Só depois de reler o estado
  // diretamente no provedor aplicamos o novo preço recorrente e os novos limites.
  // Ela vale até o fim do período em que foi calculada (`troca_reserva_ate`):
  //   - paga no prazo: o plano vale na hora;
  //   - paga FORA do prazo: ela foi calculada para um período que já acabou —
  //     o plano só vale na próxima cobrança paga (agendado);
  //   - não paga e vencida (ou encerrada): morre no provedor e sai da linha —
  //     senão ela seguiria pagável e travaria toda troca com `troca_pendente`.
  if (primeira.troca_status === "aguardando_pagamento" && primeira.troca_id && primeira.troca_pagamento_ref && primeira.plano_troca_pendente_id && primeira.provedor_assinatura_id) {
    const instante = agora();
    const venceu = primeira.troca_reserva_ate !== null && Date.parse(primeira.troca_reserva_ate) <= instante.getTime();
    try {
      const adaptador = (deps.adaptador ?? adaptadorPadrao)(provedor);
      const pagamento = await adaptador.lerPagamentoProporcional(primeira.troca_pagamento_ref);
      if (pagamento === "pago") {
        const { data: alvo, error: erroAlvo } = await admin.from("cobranca_planos").select("id, nome, preco_cents, moeda, intervalo").eq("id", primeira.plano_troca_pendente_id).maybeSingle();
        if (erroAlvo || !alvo) throw new Error("plano do upgrade proporcional indisponível");
        let precoAtualizado = true;
        try {
          await adaptador.trocarPlano({ assinaturaRef: primeira.provedor_assinatura_id, plano: {
            id: alvo.id, nome: alvo.nome, precoCents: alvo.preco_cents, moeda: alvo.moeda as Moeda, intervalo: alvo.intervalo,
          } });
        } catch (e) {
          // Transitório, ou a mensalidade do período ainda aberta (Asaas): a próxima leitura tenta de novo.
          if (!(e instanceof ErroDoProvedor) || e.transitorio || e.codigo === "pagamento_do_periodo_pendente") throw e;
          // Recusa definitiva (ex.: assinatura cancelada no meio): a diferença foi
          // PAGA, então o plano vale; o preço que ficou para trás no provedor é
          // auditado por `conferirPreco` a cada releitura (`cobranca.preco_divergente`).
          precoAtualizado = false;
        }
        const plano = venceu
          ? { plano_agendado_id: primeira.plano_troca_pendente_id }
          : { plano_id: primeira.plano_troca_pendente_id, plano_agendado_id: null };
        const { data: gravacao, error: erroGravacao } = await admin.from("cobranca_assinaturas").update({
          ...plano, ...SEM_TROCA, updated_at: instante.toISOString(),
        }).eq("organization_id", orgId).eq("troca_id", primeira.troca_id).eq("troca_status", "aguardando_pagamento").select("organization_id").maybeSingle();
        if (erroGravacao) throw new Error(`upgrade pago não gravado (${erroGravacao.code ?? "sem_codigo"})`);
        if (gravacao) {
          auditar("cobranca.plano_trocado", orgId, {
            de: primeira.plano_id, para: primeira.plano_troca_pendente_id,
            quando: venceu ? "upgrade_proporcional_pago_fora_do_prazo" : "upgrade_proporcional_pago",
            ...(precoAtualizado ? {} : { preco_no_provedor: "recusado" }),
          });
        }
        primeira = await lerLinha(admin, orgId);
        if (!primeira) return { tipo: "isenta" };
      } else if (pagamento === "encerrado" || venceu) {
        if (pagamento === "pendente") await adaptador.expirarSessao(primeira.troca_pagamento_ref);
        await admin.from("cobranca_assinaturas").update(SEM_TROCA).eq("organization_id", orgId).eq("troca_id", primeira.troca_id);
      }
    } catch (e) {
      logger.warn("cobranca.upgrade_proporcional_pendente", { organization_id: orgId, codigo: e instanceof ErroDoProvedor ? e.codigo : "falha_interna" });
    }
  }

  const lidoEm = agora();
  let situacao: Situacao;
  try {
    situacao = await (deps.adaptador ?? adaptadorPadrao)(provedor).lerSituacao({
      clienteRef: cliente,
      // #4862: o recorte é a ORGANIZAÇÃO — o cliente pode ter sido adotado do
      // painel e carregar assinatura e cobrança de outra integração.
      organizacao: orgId,
      // #4056: já está na linha, e o Efi lê a assinatura por aqui (ele não tem
      // cliente). Stripe e Asaas ignoram o campo.
      assinaturaRef: primeira?.provedor_assinatura_id ?? null,
    });
  } catch (e) {
    const erro = paraErroDeLeitura(e);
    const { error } = await admin
      .from("cobranca_assinaturas")
      .update({ ultimo_erro: erro, ultimo_erro_em: lidoEm.toISOString() })
      .eq("organization_id", orgId)
      .eq("provedor_cliente_id", cliente);
    logger.warn("cobranca.leitura_falhou", {
      organization_id: orgId,
      erro,
      status: e instanceof ErroDoProvedor ? e.status : null,
      codigo: e instanceof ErroDoProvedor ? e.codigo : "fora_do_adaptador",
      erro_gravado: !error,
    });
    return { tipo: "falhou", erro, transitorio: erro === "provedor_fora" };
  }

  // Concorrência otimista na linha INTEIRA: `updated_at` é a versão dela. Se
  // alguém gravou entre a leitura da linha e agora (troca de plano, publicação,
  // prazo, outra releitura), relê a linha e recalcula UMA vez — sem isso a
  // escrita, calculada sobre a linha velha, apagaria a do outro (o
  // `plano_agendado_id` recém-agendado, ou o "voltou ao teste" da publicação).
  // O provedor NÃO é relido: a leitura dele é o dado mais novo que existe.
  let linha: Linha | null = primeira;
  for (let tentativa = 1; ; tentativa += 1) {
    // Isentada, publicada ou com outro cliente no meio: esta leitura é de outra
    // conta ou de ninguém. Aplicá-la daria "ativa" a quem voltou ao teste.
    if (!linha || linha.provedor !== provedor || linha.provedor_cliente_id !== cliente) return { tipo: "descartada" };
    const r = aplicarLeitura(
      {
        estado: linha.estado,
        planoId: linha.plano_id,
        planoAgendadoId: linha.plano_agendado_id,
        trialAte: emData(linha.trial_ate),
        vencidaDesde: emData(linha.vencida_desde),
        proximoVencimento: emData(linha.proximo_vencimento),
        provedorAssinaturaId: linha.provedor_assinatura_id,
      },
      situacao,
      lidoEm,
    );
    const campos: Record<string, unknown> = {
      estado: r.estado,
      vencida_desde: emTexto(r.vencidaDesde),
      proximo_vencimento: emTexto(r.proximoVencimento),
      periodo_pago_desde: situacao.periodoPagoDesde?.toISOString() ?? null,
      cancela_no_fim: r.cancelaNoFim,
      provedor_assinatura_id: r.provedorAssinaturaId,
      assinaturas_vivas: r.assinaturasVivas,
      relida_em: lidoEm.toISOString(),
      // A entrada paga (#5800) NÃO é zerada aqui: quem espera o primeiro
      // pagamento é justamente quem não tem período pago, então a marca é o
      // único lugar onde "este pagamento é o primeiro" sobrevive até a régua.
      // Ela sai em `reconhecerEntradaPaga`, depois do aviso — assim a rodada que
      // reativar primeiro (sinal ou cron) escolhe o texto certo. Exceção: quando
      // o provedor não devolve período pago, a marca não guardaria informação
      // nenhuma e é zerada aqui, como antes.
      ...(linha.pagamento_inicial_pendente && situacao.existe && situacao.periodoPagoDesde == null
        ? { pagamento_inicial_pendente: false }
        : {}),
      ultimo_erro: r.ultimoErro,
      ultimo_erro_em: r.ultimoErro === null ? null : lidoEm.toISOString(),
      link_de_pagamento: situacao.linkDePagamento,
      updated_at: lidoEm.toISOString(),
      // O plano só existe no nosso banco: a leitura o toca só quando o agendado virou.
      ...(r.planoAplicado ? { plano_id: r.planoId, plano_agendado_id: r.planoAgendadoId } : {}),
      // Assinatura morta: o agendado era dela. Sem gravar o descarte, ele viraria na renovação seguinte.
      ...(r.descartarAgendado ? { plano_agendado_id: null } : {}),
      ...(r.zerarAviso ? { ultimo_aviso: null, ultimo_aviso_em: null } : {}),
      // Reserva de checkout EM ANDAMENTO (sem link, prazo vivo) não é desta leitura: o
      // checkout a fecha na fase 3 por compare-and-set nela. No Asaas o cliente é gravado
      // ANTES de criar a assinatura, e o aviso dela pode chegar aqui no meio — limpar
      // agora dava "link de pagamento não gravado" (500 falso) a quem acabou de assinar.
      ...(r.limparCheckout && !reservaEmAndamento(linha, lidoEm)
        ? { checkout_url: null, checkout_expira_em: null, checkout_sessao_id: null }
        : {}),
    };
    // Duas guardas: a linha é a que foi lida (updated_at) e nenhuma leitura
    // mais NOVA já foi aplicada (relida_em) — sinal e cron correm juntos.
    const { data: aplicada, error } = await admin
      .from("cobranca_assinaturas")
      .update(campos)
      .eq("organization_id", orgId)
      .eq("updated_at", linha.updated_at)
      .or(`relida_em.is.null,relida_em.lt."${lidoEm.toISOString()}"`)
      .select("organization_id")
      .maybeSingle();
    if (error) throw new Error(`cobranca: gravação da leitura falhou (${error.code ?? "sem_codigo"})`);
    if (aplicada) {
      if (r.mudouEstado) {
        auditar("cobranca.estado_mudou", orgId, { de: linha.estado, para: r.estado, status_bruto: situacao.statusBruto });
      }
      if (r.planoAplicado) {
        auditar("cobranca.plano_trocado", orgId, { de: linha.plano_id, para: r.planoId, quando: "aplicado" });
      }
      if (r.zerarAviso) await fecharAvisosDaRegua(admin, orgId);
      // #2609: a releitura também CONFERE o preço — é a única hora em que o
      // provedor foi lido, então é aqui ou nunca.
      await conferirPreco(admin, orgId, {
        provedor,
        planoId: r.planoAgendadoId ?? r.planoId,
        precoDoProvedor: situacao.precoCents,
        assinaturaRef: situacao.assinaturaRef,
      });
      return { tipo: "aplicada", estado: r.estado, mudou: r.mudouEstado, acao: await aplicarRegua(admin, orgId, deps, situacao.precoCents) };
    }
    if (tentativa === 2) return { tipo: "descartada" };
    linha = await lerLinha(admin, orgId);
  }
}

/**
 * #2609 — o preço da assinatura NO PROVEDOR contra o preço do PLANO gravado.
 * O alvo é o AGENDADO, senão o atual: é o mesmo que `troca.ts` leva ao provedor
 * (e que `reconciliar` usa para desfazer), então depois de uma troca os dois são
 * o mesmo número — divergir é drift, e drift é o que se quer ver.
 *
 * Só AUDITA: mexer no preço de quem já assinou a partir de um cron seria pior que
 * o defeito (uma edição do preço do PLANO depois da assinatura também aparece
 * aqui, e quem julga é quem administra). Os DOIS números vão no metadata, mais o
 * plano e a assinatura — a conferência nunca derruba a leitura que a originou.
 */
async function conferirPreco(
  admin: SupabaseClient,
  orgId: string,
  p: { provedor: ProvedorDeCobranca; planoId: string; precoDoProvedor: number | null; assinaturaRef: string | null },
): Promise<void> {
  if (p.precoDoProvedor === null) return;
  const { data, error } = await admin.from("cobranca_planos").select("preco_cents").eq("id", p.planoId).maybeSingle();
  if (error || !data) return;
  const precoDoPlano = (data as { preco_cents: number }).preco_cents;
  if (precoDoPlano === p.precoDoProvedor) return;
  auditar("cobranca.preco_divergente", orgId, {
    plano_id: p.planoId,
    preco_plano_cents: precoDoPlano,
    preco_provedor_cents: p.precoDoProvedor,
    provedor: p.provedor,
    assinatura_ref: p.assinaturaRef,
  });
}

/** Pagou: os avisos da régua na Central saem de "abertos" (o problema acabou). */
async function fecharAvisosDaRegua(admin: SupabaseClient, orgId: string): Promise<void> {
  const { error } = await admin
    .from("agent_inbox_items")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("kind", "cobranca")
    .is("ref_kind", null)
    .eq("status", "open");
  if (error) logger.warn("cobranca.avisos_nao_fechados", { organization_id: orgId, codigo: error.code ?? null });
}

async function registrarAviso(
  admin: SupabaseClient,
  orgId: string,
  aviso: AvisoDaRegua,
  desde: Date | null,
  texto: TextoDoAviso,
): Promise<boolean> {
  const { data, error } = await admin.rpc("fn_cobranca_registrar_aviso", {
    p_org: orgId,
    p_aviso: aviso,
    p_desde: emTexto(desde),
    p_titulo: texto.titulo,
    p_corpo: texto.corpo,
    p_severidade: texto.severidade,
  });
  if (error) throw new Error(`cobranca: aviso não registrado (${error.code ?? "sem_codigo"})`);
  return data === true;
}

const mudou = (data: unknown) => (data as { changed?: unknown } | null)?.changed === true;

export async function aplicarRegua(
  admin: SupabaseClient,
  orgId: string,
  deps: DependenciasDaCobranca = {},
  /** O preço que o provedor ACABOU de devolver; `null` = esta passada só leu o banco. */
  precoLidoCents: number | null = null,
): Promise<AcaoDaRegua["tipo"]> {
  const agora = (deps.agora ?? (() => new Date()))();
  const linha = await lerLinha(admin, orgId);
  if (!linha) return "nada";
  const { data: orgLida, error: erroDaOrg } = await admin
    .from("organizations")
    .select("status, suspended_kind, locale, timezone")
    .eq("id", orgId)
    .maybeSingle();
  if (erroDaOrg) throw new Error(`cobranca: leitura da empresa falhou (${erroDaOrg.code ?? "sem_codigo"})`);
  const org = orgLida as { status: string; suspended_kind: string | null; locale: string | null; timezone: string | null } | null;
  if (!org) return "nada";

  const decisao = decidirRegua(
    {
      estado: linha.estado,
      temProvedor: linha.provedor !== null,
      cancelaNoFim: linha.cancela_no_fim,
      assinaturasVivas: linha.assinaturas_vivas,
      trialAte: emData(linha.trial_ate),
      vencidaDesde: emData(linha.vencida_desde),
      proximoVencimento: emData(linha.proximo_vencimento),
      prazoExtraAte: emData(linha.prazo_extra_ate),
      ultimoAviso: linha.ultimo_aviso,
      ultimoAvisoEm: emData(linha.ultimo_aviso_em),
      relidaEm: emData(linha.relida_em),
      entradaPendente: primeiroPagamentoPendente(linha),
      cobraNoCartao: linha.provedor === "polar" && precoLidoCents !== null,
      periodoPagoDesde: emData(linha.periodo_pago_desde),
    },
    { status: org.status, suspendedKind: org.suspended_kind },
    agora,
    await (deps.tolerancia ?? toleranciaDias)(),
  );

  if (decisao.estado !== linha.estado || decisao.gravarVencidaDesde !== null) {
    // Compare-and-set no estado lido: se alguém mudou a linha no meio, a próxima rodada decide de novo.
    const { data: gravou, error } = await admin
      .from("cobranca_assinaturas")
      .update({
        estado: decisao.estado,
        ...(decisao.gravarVencidaDesde ? { vencida_desde: decisao.gravarVencidaDesde.toISOString() } : {}),
        updated_at: agora.toISOString(),
      })
      .eq("organization_id", orgId)
      .eq("estado", linha.estado)
      .select("organization_id")
      .maybeSingle();
    if (error) throw new Error(`cobranca: transição de tempo não gravada (${error.code ?? "sem_codigo"})`);
    if (!gravou) return "nada";
    if (decisao.estado !== linha.estado) {
      auditar("cobranca.estado_mudou", orgId, {
        de: linha.estado,
        para: decisao.estado,
        // Sem provedor, `ativa` só vira `em_atraso` pelo fim do período pago à mão (#5430).
        status_bruto: linha.estado === "ativa" ? "regua:fim_do_periodo_pago" : "regua:fim_do_teste",
      });
    }
  }

  const idioma = normalizarIdioma(org.locale);
  const contexto = { idioma, fuso: org.timezone };
  const enviar = deps.enviarAviso ?? enviarAvisoAosAdmins;
  const acao = decisao.acao;
  switch (acao.tipo) {
    case "nada":
      // #5800: o primeiro pagamento pode chegar numa passada em que não há o que
      // reativar — a empresa já foi liberada por outro caminho (painel, rodada
      // concorrente) e o aviso já saiu por lá. A entrada é reconhecida aqui para
      // a linha não ficar "aguardando o primeiro pagamento" com a empresa ativa.
      if (primeiroPagamentoConfirmado(linha)) await reconhecerEntradaPaga(admin, orgId, agora);
      return "nada";
    case "reativar": {
      const { data, error } = await admin.rpc("fn_reativar_organizacao", {
        p_org: orgId,
        p_kind_exigido: SUSPENSAO_DE_COBRANCA,
        p_ator: null,
      });
      if (error) throw new Error(`cobranca: reativação falhou (${error.code ?? "sem_codigo"})`);
      // O estado da empresa mora no snapshot de autorização em cache (30 s), que
      // é memória do PROCESSO (`lib/auth/cache-curto.ts`). Isto só vale na hora
      // quando a régua roda no app: "Já paguei", cancelar, cron/cobranca,
      // admin/cobranca/conexao. Pelo webhook do provedor ela roda no worker
      // (`sinal.handler` via event_log), e lá o teto do app segue sendo o TTL.
      invalidarOrg(orgId);
      // #5800: a entrada paga e o atraso quitado liberam a empresa pelo MESMO
      // caminho, e o texto é o único que difere. Quem pagou a entrada nunca viu
      // o produto funcionar: "tudo voltou a funcionar" e "as conversas da
      // suspensão" descrevem uma perda que ele não teve.
      const primeiroPagamento = primeiroPagamentoConfirmado(linha);
      if (!mudou(data)) {
        // Outra rodada (cron, painel) reativou primeiro — ela mandou o aviso.
        // Se esta era a entrada paga, a marca sai aqui para a linha não ficar
        // "aguardando o primeiro pagamento" com a empresa já liberada.
        if (primeiroPagamento) await reconhecerEntradaPaga(admin, orgId, agora);
        return "nada";
      }
      auditar("cobranca.org_reativada", orgId, { motivo: "pagamento_confirmado" });
      await enviar(admin, { id: orgId, idioma }, textoDoAviso(primeiroPagamento ? "primeiro_pagamento" : "liberada", { ...contexto, data: null, origem: "atraso" }), null);
      if (primeiroPagamento) await reconhecerEntradaPaga(admin, orgId, agora);
      return "reativar";
    }
    case "suspender": {
      // A decisão veio da linha lida acima; um pagamento pode ter sido gravado
      // no meio. A função trava a linha e só suspende quem AINDA deve.
      const { data, error } = await admin.rpc("fn_cobranca_suspender_se_devendo", {
        p_org: orgId,
        p_motivo: MOTIVO_DA_SUSPENSAO,
      });
      if (error) throw new Error(`cobranca: suspensão falhou (${error.code ?? "sem_codigo"})`);
      invalidarOrg(orgId);
      if (!mudou(data)) return "nada";
      auditar("cobranca.org_suspensa", orgId, { debito_desde: acao.debitoDesde.toISOString() });
      // A origem importa aqui: quem foi suspenso no fim do teste grátis não tem
      // pagamento esperando, e a frase diz "assine", não "aguarde a confirmação".
      const texto = textoDoAviso("suspensa", { ...contexto, data: null, origem: acao.origem });
      if (await registrarAviso(admin, orgId, "suspensa", acao.debitoDesde, texto)) {
        await enviar(admin, { id: orgId, idioma }, texto, linha.link_de_pagamento);
      }
      return "suspender";
    }
    case "avisar": {
      const cobranca =
        acao.origem === "teste_com_cartao" && precoLidoCents !== null ? await primeiraCobranca(admin, linha, precoLidoCents, deps) : null;
      const texto = textoDoAviso(acao.aviso, { ...contexto, data: acao.data, origem: acao.origem, cobranca });
      if (!(await registrarAviso(admin, orgId, acao.aviso, acao.debitoDesde, texto))) return "nada";
      await enviar(admin, { id: orgId, idioma }, texto, linha.link_de_pagamento);
      return "avisar";
    }
    case "cancelar_no_provedor": {
      if (linha.provedor === null || linha.provedor_assinatura_id === null) return "nada";
      // HTTP antes da escrita curta, fora de transação (§7, regra comum).
      await (deps.adaptador ?? adaptadorPadrao)(linha.provedor).cancelarNoFim(linha.provedor_assinatura_id);
      const { error } = await admin
        .from("cobranca_assinaturas")
        .update({ cancela_no_fim: true, updated_at: agora.toISOString() })
        .eq("organization_id", orgId);
      if (error) throw new Error(`cobranca: cancelamento não gravado (${error.code ?? "sem_codigo"})`);
      auditar("cobranca.assinatura_cancelada", orgId, { motivo: "org_redigida" });
      return "cancelar_no_provedor";
    }
  }
}

/**
 * Quanto sai do cartão quando o teste acabar: o preço da ASSINATURA, que não muda
 * quando o do plano é editado depois. Falhou, LANÇA: o aviso ainda não foi
 * gravado e a próxima rodada tenta de novo — um valor errado num aviso de cobrança
 * é pior que uma hora de atraso.
 */
async function primeiraCobranca(
  admin: SupabaseClient,
  linha: Linha,
  precoCents: number,
  deps: DependenciasDaCobranca,
): Promise<PrimeiraCobranca> {
  const { data, error } = await admin
    .from("cobranca_planos")
    .select("moeda")
    .eq("id", linha.plano_agendado_id ?? linha.plano_id)
    .maybeSingle();
  if (error || !data) throw new Error(`cobranca: plano do aviso ilegível (${error?.code ?? "sem_plano"})`);
  const ad = linha.provedor === null ? null : (deps.adaptador ?? adaptadorPadrao)(linha.provedor);
  const impostoPorFora = linha.provedor_cliente_id !== null && (await ad?.impostoPorFora?.(linha.provedor_cliente_id)) === true;
  return { precoCents, moeda: (data as { moeda: Moeda }).moeda, impostoPorFora };
}

/**
 * A entrada paga foi reconhecida (#5800): o primeiro pagamento deixa de estar
 * pendente na linha. Só acontece DEPOIS do aviso — é o que faz o texto da
 * liberação sobreviver à corrida entre o sinal e a rodada do cron. Falha aqui
 * não desfaz a reativação nem engole o e-mail: a próxima passada da régua
 * reconhece a marca (empresa já ativa, `mudou` falso).
 */
async function reconhecerEntradaPaga(admin: SupabaseClient, orgId: string, agora: Date): Promise<void> {
  const { error } = await admin
    .from("cobranca_assinaturas")
    .update({ pagamento_inicial_pendente: false, updated_at: agora.toISOString() })
    .eq("organization_id", orgId);
  if (error) logger.warn("cobranca.entrada_paga_nao_reconhecida", { organization_id: orgId, codigo: error.code ?? null });
}

function reservaEmAndamento(linha: Linha, agora: Date): boolean {
  return linha.checkout_url === null && linha.checkout_expira_em !== null && new Date(linha.checkout_expira_em).getTime() > agora.getTime();
}
