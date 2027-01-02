/**
 * Sincronização do catálogo com o Bling — issue #5217.
 *
 * O caminho é o MESMO do feed (`catalog-feed-sync`): buscar a origem, montar os
 * registros, planejar (`planejarRodada`) e aplicar (`aplicarPlano`). O que este
 * módulo acrescenta é a tradução da API do Bling, o cofre dos tokens e o
 * casamento por SKU de quem já tem o produto cadastrado à mão/por planilha.
 *
 * ─── Casar por id E por SKU, sem duplicar ───────────────────────────────────
 *
 * 1. `id_externo = "bling:<id>"` é a chave estável do produto no ERP: a mesma
 *    rodada que cria também atualiza, sem duplicar.
 * 2. Antes de planejar, produto do catálogo que ainda não tem `id_externo`
 *    (cadastro manual ou importação de planilha) e cujo `codigo` é igual ao
 *    SKU (`codigo`) do produto no Bling ADOTA o `bling:<id>` na própria linha.
 *    Assim a primeira sincronização de uma loja que já usava planilha atualiza
 *    preço e estoque do produto existente em vez de criar um gêmeo.
 *
 * ─── Falha não desativa catálogo ────────────────────────────────────────────
 *
 * Token recusado, erro de rede, paginação além do teto ou resposta sem lista:
 * nada é aplicado. A rodada só registra o erro em `bling_credentials` (status
 * `token_expirado` quando é 401), e o catálogo fica como estava. Só uma leitura
 * completa e válida chega ao planejador — que ainda tem as próprias travas de
 * desativação.
 */
import { randomUUID } from "node:crypto";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  aplicarPlano,
  type BancoDoFeed,
  type CamposDoUpdate,
  type LinhaDoProduto,
} from "@/lib/catalogo/feed-aplicacao";
import { planejarRodada, resumoDoPlano } from "@/lib/catalogo/feed";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { lerProdutosDoFeed } from "@/lib/catalogo/produtos-do-feed";
import {
  idExternoDoProduto,
  listarProdutosDoBling,
  registrosDoFeedBling,
  type ProdutoDoBling,
} from "./cliente";
import { BLING_MARGEM_DE_RENOVACAO_MS, mensagemDeErro, type BuscaHttp } from "./config";
import {
  carregarCredenciaisBling,
  CredencialBlingIlegivelError,
  gravarTokensBling,
  marcarSucessoBling,
  registrarFalhaBling,
  type CredenciaisBling,
} from "./credenciais";
import { renovarTokens } from "./oauth";

export interface ResultadoDaConexaoBling {
  organization_id: string;
  criados: number;
  atualizados: number;
  desativados: number;
  inalterados: number;
  erros: number;
  /** Produtos manuais que passaram a ser casados pelo `codigo` (SKU) nesta rodada. */
  vinculados: number;
  falhou?: string;
}

export interface OpcoesDaSincronizacaoBling {
  fetchImpl?: BuscaHttp;
  agora?: Date;
}

function resultadoVazio(organizationId: string): ResultadoDaConexaoBling {
  return {
    organization_id: organizationId,
    criados: 0,
    atualizados: 0,
    desativados: 0,
    inalterados: 0,
    erros: 0,
    vinculados: 0,
  };
}

function textoDe(valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  if (typeof valor === "object") return "";
  return String(valor).trim();
}

function normalizarSku(sku: string): string {
  return sku.trim().toLowerCase();
}

/**
 * Produto já cadastrado à mão/por planilha com o MESMO SKU do produto no Bling
 * ganha o `id_externo` do ERP, para ser atualizado em vez de duplicado.
 *
 * A falha aqui é silenciosa de propósito: é um extra de compatibilidade, e
 * derrubar a rodada porque uma adoção não gravou impediria a atualização de
 * preço/estoque que o conector existe para fazer. O que não pode é roubar linha
 * de outro feed: só entra quem tem `id_externo` nulo.
 */
async function adotarProdutosPorSku(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  produtos: readonly ProdutoDoBling[],
): Promise<number> {
  const candidatos: Array<{ linhaId: string; idExterno: string; chave: string }> = [];
  const codigos = new Set<string>();
  for (const produto of produtos) {
    const codigo = textoDe(produto.codigo);
    const idExterno = idExternoDoProduto(produto);
    if (codigo === "" || idExterno === null) continue;
    codigos.add(codigo);
    candidatos.push({ linhaId: "", idExterno, chave: normalizarSku(codigo) });
  }
  if (codigos.size === 0) return 0;

  const { data, error } = await admin
    .from("catalog_products")
    .select("id,codigo")
    .eq("organization_id", orgId)
    .is("id_externo", null)
    .in("codigo", [...codigos]);
  if (error || !data?.length) return 0;

  const porSku = new Map<string, string>();
  for (const linha of data as unknown as { id: string; codigo: string }[]) {
    const chave = normalizarSku(linha.codigo);
    if (!porSku.has(chave)) porSku.set(chave, linha.id);
  }

  const usados = new Set<string>();
  let vinculados = 0;
  for (const candidato of candidatos) {
    const linhaId = porSku.get(candidato.chave);
    if (!linhaId || usados.has(linhaId)) continue;
    usados.add(linhaId);
    const { error: erroDoVinculo } = await admin
      .from("catalog_products")
      .update({ id_externo: candidato.idExterno })
      .eq("id", linhaId)
      .eq("organization_id", orgId)
      .is("id_externo", null);
    if (!erroDoVinculo) vinculados += 1;
  }
  return vinculados;
}

async function renovarEPersistir(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  credenciais: CredenciaisBling,
  opcoes: OpcoesDaSincronizacaoBling,
): Promise<{ ok: true; accessToken: string } | { ok: false; motivo: string }> {
  if (!credenciais.refreshToken) {
    return {
      ok: false,
      motivo:
        "token do Bling vencido e sem refresh_token — a revenda precisa autorizar o aplicativo de novo",
    };
  }
  const renovado = await renovarTokens({
    clientId: credenciais.clientId,
    clientSecret: credenciais.clientSecret,
    refreshToken: credenciais.refreshToken,
    fetchImpl: opcoes.fetchImpl,
    agora: opcoes.agora,
  });
  if (!renovado.ok) {
    return { ok: false, motivo: `não foi possível renovar o token do Bling: ${renovado.motivo}` };
  }
  const erroGravacao = await gravarTokensBling(admin, orgId, renovado.tokens);
  if (erroGravacao) {
    return {
      ok: false,
      motivo: `não foi possível guardar o token renovado do Bling: ${erroGravacao}`,
    };
  }
  return { ok: true, accessToken: renovado.tokens.accessToken };
}

/**
 * Sincroniza UMA organização. Separado do laço para o teste exercitar o
 * conector com banco e API falsos sem montar auth/cron.
 */
export async function sincronizarBlingDaOrganizacao(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  opcoes: OpcoesDaSincronizacaoBling = {},
): Promise<ResultadoDaConexaoBling> {
  const resumo = resultadoVazio(orgId);
  const agora = opcoes.agora ?? new Date();

  const falhar = async (motivo: string, erroDeToken: boolean) => {
    const curto = motivo.slice(0, 300);
    const erroDoRastro = await registrarFalhaBling(admin, orgId, curto, erroDeToken);
    if (erroDoRastro) {
      logger.error("[catalog-bling-sync] não gravou a falha na conexão", {
        organization_id: orgId,
        erro: erroDoRastro,
      });
    }
    return { ...resumo, falhou: curto };
  };

  try {
    const credenciais = await carregarCredenciaisBling(admin, orgId);
    if (!credenciais) return resumo;

    const expiraEm = credenciais.tokenExpiraEm?.getTime() ?? null;
    const precisaRenovar =
      credenciais.accessToken === null ||
      (expiraEm !== null && expiraEm <= agora.getTime() + BLING_MARGEM_DE_RENOVACAO_MS);

    let accessToken: string | null = null;
    let renovou = false;
    if (precisaRenovar) {
      const renovacao = await renovarEPersistir(admin, orgId, credenciais, opcoes);
      if (!renovacao.ok) return falhar(renovacao.motivo, true);
      accessToken = renovacao.accessToken;
      renovou = true;
    } else {
      accessToken = credenciais.accessToken;
    }
    if (!accessToken) return falhar("sem token de acesso do Bling", true);

    let lista = await listarProdutosDoBling({ accessToken, fetchImpl: opcoes.fetchImpl });

    // Token ainda no prazo mas recusado pelo Bling (revogado, trocado no ERP):
    // uma renovação e uma segunda chance; se falhar de novo, erro de token.
    if (!lista.ok && lista.erroDeToken && !renovou && credenciais.refreshToken) {
      const renovacao = await renovarEPersistir(admin, orgId, credenciais, opcoes);
      if (!renovacao.ok) return falhar(renovacao.motivo, true);
      accessToken = renovacao.accessToken;
      renovou = true;
      lista = await listarProdutosDoBling({ accessToken, fetchImpl: opcoes.fetchImpl });
    }
    if (!lista.ok) return falhar(lista.motivo, lista.erroDeToken);

    const produtos = lista.produtos;
    const vinculados = await adotarProdutosPorSku(admin, orgId, produtos);

    const catalogo = await lerProdutosDoFeed(admin, orgId, { origem: "bling" });
    if (!catalogo.ok) throw new Error(catalogo.erro);

    const moeda = await moedaDaOrganizacao(admin, orgId);
    const plano = planejarRodada(registrosDoFeedBling(produtos), {
      existentes: catalogo.produtos,
      moeda,
      agora,
    });
    if (plano.recusa) throw new Error(plano.recusa);
    const contagem = resumoDoPlano(plano);

    const banco: BancoDoFeed = {
      criar: async (linha: LinhaDoProduto) => {
        // O tenant vai EXPLÍCITO no payload, resolvido da conexão (não do plano):
        // o service role contorna a RLS, e o organization_id é o que impede a
        // linha de nascer no tenant errado.
        const { error: erroInsert } = await admin
          .from("catalog_products")
          .insert({ ...linha, organization_id: orgId });
        return erroInsert ? erroInsert.message : null;
      },
      atualizar: async (id: string, campos: CamposDoUpdate) => {
        const { error: erroUpdate } = await admin
          .from("catalog_products")
          .update(campos)
          .eq("id", id)
          .eq("organization_id", orgId);
        return erroUpdate ? erroUpdate.message : null;
      },
      desativar: async (ids: readonly string[]) => {
        const { error: erroDesativar } = await admin
          .from("catalog_products")
          .update({ ativo: false })
          .in("id", [...ids])
          .eq("organization_id", orgId);
        return erroDesativar ? erroDesativar.message : null;
      },
    };

    const aplicado = await aplicarPlano(banco, plano, {
      orgId,
      moeda,
      t: (texto) => texto,
      requestId: randomUUID(),
    });

    Object.assign(resumo, {
      criados: aplicado.criados.length,
      atualizados: aplicado.atualizados.length,
      desativados: aplicado.desativados.length,
      inalterados: contagem.inalterados,
      erros: contagem.erros + aplicado.falhas.length,
      vinculados,
    });

    const erroDoRastro = await marcarSucessoBling(
      admin,
      orgId,
      resumo as unknown as Record<string, unknown>,
    );
    if (erroDoRastro) {
      logger.warn("[catalog-bling-sync] não gravou o resumo da rodada", {
        organization_id: orgId,
        erro: erroDoRastro,
      });
    }
    return resumo;
  } catch (erro) {
    const detalhe =
      erro instanceof CredencialBlingIlegivelError
        ? erro.message
        : `a sincronização com o Bling falhou: ${mensagemDeErro(erro)}`;
    return falhar(detalhe, false);
  }
}

/**
 * Roda as organizações que o cron leu de `bling_credentials` (o `select`
 * cross-tenant mora na rota, para a régua de tenant não precisar de exceção
 * nova em `lib/`). `null` = a instalação não tem o módulo `catalogo_por_feed`.
 */
export async function sincronizarConexoesBling(
  admin: ReturnType<typeof createAdminClient>,
  organizationIds: readonly string[],
  opcoes: OpcoesDaSincronizacaoBling = {},
): Promise<ResultadoDaConexaoBling[] | null> {
  if (!(await moduloLigado(admin, "catalogo_por_feed"))) return null;
  if (organizationIds.length === 0) return [];

  const paradas = new Set<string>(await idsDeOrgsParadas(admin));
  const resultados: ResultadoDaConexaoBling[] = [];

  for (const organizationId of organizationIds) {
    const base = resultadoVazio(organizationId);
    if (paradas.has(organizationId)) {
      resultados.push({ ...base, falhou: "organizacao_parada" });
      continue;
    }
    if (!(await moduloLigado(admin, "catalogo_por_feed", organizationId))) {
      resultados.push({ ...base, falhou: "modulo_desligado_na_empresa" });
      continue;
    }
    try {
      resultados.push(await sincronizarBlingDaOrganizacao(admin, organizationId, opcoes));
    } catch (erro) {
      const detalhe = mensagemDeErro(erro);
      logger.warn("[catalog-bling-sync] conexão falhou", {
        organization_id: organizationId,
        erro: detalhe.slice(0, 300),
      });
      resultados.push({ ...base, falhou: detalhe.slice(0, 300) });
    }
  }
  return resultados;
}
