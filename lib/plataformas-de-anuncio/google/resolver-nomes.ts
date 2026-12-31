import type { SupabaseClient } from "@supabase/supabase-js";
import { lerNomesDeEntidadesGoogle, type NomesGoogleAds } from "./api-google-ads";
import { googleAdsEstaConfigurado } from "./config";
import { lerContaDeRelatorio, type ContaDeRelatorio } from "./contas-de-relatorio";
import type { LinhaPainelGoogle } from "./painel";

const TTL_DIARIO_MS = 86_400_000;
const LIMITE_CACHE = 500;
const APENAS_DIGITOS = /^\d+$/;

const cacheDiario = new Map<string, { expiraEm: number; dados: NomesGoogleAds }>();

export function limparCacheNomesGoogle(): void {
  cacheDiario.clear();
}

export function extrairIdNumerico(valor: string | null, idExplicito: string | null): string | null {
  const texto = valor?.trim() ?? "";
  const id = idExplicito?.trim() ?? "";
  if (texto && !APENAS_DIGITOS.test(texto)) return null;
  if (id && APENAS_DIGITOS.test(id)) return id;
  if (texto && APENAS_DIGITOS.test(texto)) return texto;
  return null;
}

export function formatarNomeComId(nome: string, id: string): string {
  const limpo = nome.trim();
  if (!limpo || limpo === id) return id;
  return `${limpo} (${id})`;
}

async function obterNomesDaConta(
  admin: SupabaseClient,
  orgId: string,
  customerId: string,
  hoje: string,
): Promise<NomesGoogleAds | null> {
  const chave = `${orgId}:${customerId}:${hoje}`;
  const agora = Date.now();
  const emCache = cacheDiario.get(chave);
  if (emCache && emCache.expiraEm > agora) return emCache.dados;

  try {
    const conexao = await lerContaDeRelatorio(admin, orgId, customerId);
    if (!conexao.ok) return null;
    const resposta = await lerNomesDeEntidadesGoogle(conexao.dados);
    if (!resposta.ok) return null;
    if (resposta.dados.parcial) return resposta.dados;
    if (cacheDiario.size >= LIMITE_CACHE) {
      const maisAntiga = cacheDiario.keys().next().value;
      if (maisAntiga !== undefined) cacheDiario.delete(maisAntiga);
    }
    cacheDiario.set(chave, { expiraEm: agora + TTL_DIARIO_MS, dados: resposta.dados });
    return resposta.dados;
  } catch {
    return null;
  }
}

/**
 * Cruza IDs numéricos salvos via ValueTrack (ex.: utm_campaign={campaignid})
 * com os nomes retornados pela API do Google Ads usando cache diário por conta.
 */
export async function resolverNomesPainelGoogle(
  admin: SupabaseClient,
  orgId: string,
  linhas: LinhaPainelGoogle[],
  contas: readonly ContaDeRelatorio[],
  hoje: string,
): Promise<LinhaPainelGoogle[]> {
  if (!linhas.length || !contas.length || !googleAdsEstaConfigurado("relatorio")) {
    return linhas;
  }

  let precisaResolver = false;
  let temLinhaSemConta = false;
  const contasNecessarias = new Set<string>();

  for (const linha of linhas) {
    const idCampanha = extrairIdNumerico(linha.campanha, linha.campanhaId);
    const idGrupo = extrairIdNumerico(linha.grupo, linha.grupoId);
    if (!idCampanha && !idGrupo) continue;
    precisaResolver = true;
    if (linha.conta) contasNecessarias.add(linha.conta);
    else temLinhaSemConta = true;
  }

  if (!precisaResolver) return linhas;

  const contasParaConsultar = temLinhaSemConta
    ? contas
    : contas.filter((c) => contasNecessarias.has(c.customerId));

  if (!contasParaConsultar.length) return linhas;

  const resultados = await Promise.all(
    contasParaConsultar.map(async (conta) => ({
      customerId: conta.customerId,
      nomes: await obterNomesDaConta(admin, orgId, conta.customerId, hoje),
    })),
  );

  const porConta = new Map<string, NomesGoogleAds>();
  const campanhasGerais: Record<string, string> = {};
  const gruposGerais: Record<string, string> = {};

  for (const { customerId, nomes } of resultados) {
    if (!nomes) continue;
    porConta.set(customerId, nomes);
    Object.assign(campanhasGerais, nomes.campanhas);
    Object.assign(gruposGerais, nomes.grupos);
  }

  if (!porConta.size) return linhas;

  return linhas.map((linha) => {
    const fonte = linha.conta ? porConta.get(linha.conta) : undefined;
    const mapaCampanhas = fonte ? fonte.campanhas : !linha.conta ? campanhasGerais : undefined;
    const mapaGrupos = fonte ? fonte.grupos : !linha.conta ? gruposGerais : undefined;

    const idCampanha = extrairIdNumerico(linha.campanha, linha.campanhaId);
    const nomeCampanha = idCampanha && mapaCampanhas ? mapaCampanhas[idCampanha] : undefined;

    const idGrupo = extrairIdNumerico(linha.grupo, linha.grupoId);
    const nomeGrupo = idGrupo && mapaGrupos ? mapaGrupos[idGrupo] : undefined;

    if (!nomeCampanha && !nomeGrupo) return linha;

    return {
      ...linha,
      ...(nomeCampanha && idCampanha
        ? {
            campanha: formatarNomeComId(nomeCampanha, idCampanha),
            campanhaId: linha.campanhaId ?? idCampanha,
          }
        : {}),
      ...(nomeGrupo && idGrupo
        ? {
            grupo: formatarNomeComId(nomeGrupo, idGrupo),
            grupoId: linha.grupoId ?? idGrupo,
          }
        : {}),
    };
  });
}
