/**
 * O DESPACHANTE DA BUSCA — a #1758 torna o provedor ESCOLHA da organização,
 * e não constante de módulo.
 *
 * ─── POR QUE FICA AQUI E NÃO DENTRO DE `provider.ts` ───────────────────────
 *
 * `provider.ts` é o contrato: `EscopoDaFalha` (linha 14) e `ProspectingError`
 * (linha 16) são o que `worker.ts` e `guard.ts` leem para decidir se a fila
 * para ou se o candidato falha. Quem despacha não pode ser quem define o erro:
 * se a escolha morasse lá dentro, qualquer refactor do despacho passaria a
 * tocar o contrato. Aqui só SELECIONA uma implementação — os erros saem dos
 * provedores intactos, da mesma classe, com o mesmo status e o mesmo escopo.
 *
 * ─── DE ONDE VEM A ESCOLHA ─────────────────────────────────────────────────
 *
 * `organizations.settings.prospecting.provider`, o MESMO mecanismo de
 * `settings.llm.provider` que o motor de IA já lê (`lib/agent-engine/edge/llm/
 * credentials.ts:232`). `settings` é jsonb compartilhado e a leitura é
 * DEFENSIVA pelos mesmos motivos do irmão: qualquer chave pode chegar ali, e
 * campo com tipo errado cai no default, nunca em exception no meio de uma
 * busca. **Sem migration nenhuma** — a resposta para a pergunta 1 do corpo da
 * issue é esta opção: a escolha vive no jsonb que já existe, não em coluna nova
 * de `prospecting_settings`.
 *
 * Quem não escolheu nada (`settings` vazio, `prospecting` ausente, `provider`
 * ausente) recebe `apify`, que é o default declarado na issue: a organização
 * que nunca ouviu falar desta mudança continua com EXATAMENTE o caminho de
 * hoje, inclusive a validação da credencial em `users/me`.
 *
 * ─── A CREDENCIAL NÃO MUDA DE LUGAR ────────────────────────────────────────
 *
 * `prospecting_settings.credential_encrypted` já é por organização e já é
 * cifrada pela mesma camada (`store.ts`, `configureCredential`) — mesma
 * coluna, mesmo endereçamento, mesma cifra. Ela NÃO está presa a um provedor:
 * a escolha mora em `organizations.settings` e a chave em `prospecting_settings`,
 * e nada liga uma à outra. Trocar a escolha sem regravar a chave mandaria a
 * chave antiga ao provedor novo. Com o `local-http` da #2942 o catálogo de
 * produção deixou de ser só a Apify — prender a chave ao provedor dela segue
 * pendente (#2174). Até lá, o `scavio` confere o formato da chave ANTES da
 * rede e recusa a de outro provedor, para a chave da Apify não sair para a
 * Scavio. Exceção desta fatia: o `local-http` NÃO usa essa coluna
 * (`exigeCredencialDaOrganizacao: false`) — a URL dele vem da instalação
 * (`PROSPECTING_LOCAL_HTTP_URL`), nunca da organização.
 */
import {
  ProspectingError,
  providerRequest,
  readResults as readResultsDaApify,
  readSearch as readSearchDaApify,
  startSearch as startSearchDaApify,
  type OpcoesDaBusca,
} from "./provider";
import { provedorLocalHttp, validarCredencialLocalHttp } from "./provedor-local-http";
import { provedorScavio, validarCredencialScavio } from "./provedor-scavio";
import { provedorSerper, validarCredencialSerper } from "./provedor-serper";
import { provedorDeTeste } from "./provedor-teste";
import type { SearchInput } from "./schema";

/** O que a campanha guarda de uma execução: id, estado e — se houver — dataset e custo. */
export interface DadosDaExecucao {
  id: string;
  status: string;
  defaultDatasetId?: string;
  usageTotalUsd?: number;
}

/**
 * A interface única do despacho (#1758, F2). Três operações, iguais para todo
 * provedor — é por elas que `worker.ts` e `guard.ts` não mudam: o chamador
 * continua recebendo a MESMA forma de retorno e os MESMOS `ProspectingError`
 * de sempre, venham de onde vierem.
 */
export interface ProvedorDeBusca {
  /** `opcoes.idioma`: o da organização (`idioma.ts`). Provedor que não o usa, ignora. */
  startSearch(chave: string, input: SearchInput, opcoes?: OpcoesDaBusca): Promise<DadosDaExecucao>;
  readSearch(chave: string, id: string): Promise<DadosDaExecucao>;
  readResults(chave: string, dataset: string, limit: number): Promise<Record<string, unknown>[]>;
}

/**
 * Cada escolha traz o provedor E a régua de credencial daquela fonte.
 *
 * A validação fica no registro, e não dentro da interface de três métodos,
 * porque ela não é uma operação de busca: é a pergunta que o `configure` faz
 * antes de cifrar a chave. Para a Apify a pergunta continua sendo a MESMA de
 * sempre — `users/me`, mesma URL, mesmo comportamento (controle da issue:
 * nada muda para quem não pediu). Para o provedor de teste não há rede para
 * perguntar: a chave só precisa existir.
 */
interface RegistroDoProvedor {
  provedor: ProvedorDeBusca;
  validarCredencial: (chave: string) => Promise<void>;
  /**
   * Esta escolha exige uma credencial SALVA por organização (`credential()`,
   * `store.ts`)? `apify` e `teste` sim — a chave é da organização. O
   * `local-http` da #2942 NÃO: a URL do engine vem da INSTALAÇÃO
   * (`PROSPECTING_LOCAL_HTTP_URL`), nunca da organização, então não há segredo
   * por organização para exigir.
   */
  exigeCredencialDaOrganizacao: boolean;
  /**
   * Esta escolha sabe buscar num círculo (ponto + raio, `area-da-busca.ts`)? Quem
   * não sabe recebe a busca com área recusada antes de criar a campanha: ignorar
   * o raio em silêncio traria empresas de fora da área que a pessoa marcou.
   */
  aceitaArea: boolean;
}

/** O default da issue: organização sem escolha nenhuma continua na Apify. */
export const PROVEDOR_PADRAO = "apify";

const REGISTRO: Record<string, RegistroDoProvedor> = {
  apify: {
    provedor: {
      startSearch: startSearchDaApify,
      readSearch: readSearchDaApify,
      readResults: readResultsDaApify,
    },
    validarCredencial: async (chave) => {
      await providerRequest(chave, "users/me");
    },
    exigeCredencialDaOrganizacao: true,
    aceitaArea: true,
  },
  teste: {
    provedor: provedorDeTeste,
    validarCredencial: async (chave) => {
      // Sem rede: o provedor de teste não tem o que confirmar além da chave existir.
      if (!chave.trim())
        throw new ProspectingError("Informe a chave de busca do provedor de teste.");
    },
    exigeCredencialDaOrganizacao: true,
    aceitaArea: true,
  },
  /**
   * #2942: o engine de scraping self-hosted, apontado pela INSTALAÇÃO
   * (`PROSPECTING_LOCAL_HTTP_URL`) e não pela organização. A régua é o health
   * check dele. Diferente de `teste`, ele NÃO é de ambiente: existe em
   * produção, que é justamente quem precisa dele. E não exige credencial por
   * organização — não há segredo por organização nesta fatia.
   */
  "local-http": {
    provedor: provedorLocalHttp,
    validarCredencial: validarCredencialLocalHttp,
    exigeCredencialDaOrganizacao: false,
    aceitaArea: false,
  },
  /**
   * #1758, classe 1: a API da Scavio (Google Maps), com a chave DA ORGANIZAÇÃO
   * na mesma coluna cifrada da Apify. A régua é `GET /api/v1/usage`, que não
   * gasta crédito. Síncrona: a busca roda em `readResults` (F4) e os lugares
   * saem nos nomes que `normalizeProspect()` já lê (F3).
   */
  scavio: {
    provedor: provedorScavio,
    validarCredencial: validarCredencialScavio,
    exigeCredencialDaOrganizacao: true,
    aceitaArea: false,
  },
  /**
   * A API da Serper (Google Maps), com a chave DA ORGANIZAÇÃO na mesma coluna
   * cifrada. Síncrona como a Scavio: a busca roda em `readResults`. A régua é
   * a busca web mínima (1 crédito), porque a Serper não tem rota gratuita
   * para conferir a chave.
   */
  serper: {
    provedor: provedorSerper,
    validarCredencial: validarCredencialSerper,
    exigeCredencialDaOrganizacao: true,
    aceitaArea: true,
  },
};

/** Fonte mínima do que este módulo precisa ler: uma linha de `organizations.settings`. */
export interface FonteDeSettings {
  query(sql: string, params?: unknown[]): Promise<{ rows: { settings?: unknown }[] }>;
}

/**
 * A escolha LIDA, em defensivo: `settings` é jsonb livre escrito por várias
 * telas, então nada aqui assume forma. Tipo errado, chave ausente ou valor fora
 * do catálogo só podem cair no default ou — quando a escolha EXISTE e é
 * desconhecida — falhar FECHADO, que é o padrão da casa (`provider.ts`): uma
 * escolha errada é configuração de operador, e seguir para a Apify com a chave
 * de outro provedor gastaria crédito onde ninguém pediu.
 */
function escolhaNasSettings(settings: unknown): string | null {
  if (!settings || typeof settings !== "object") return null;
  const prospeccao = (settings as Record<string, unknown>).prospecting;
  if (!prospeccao || typeof prospeccao !== "object") return null;
  const provider = (prospeccao as Record<string, unknown>).provider;
  return typeof provider === "string" && provider.trim() ? provider.trim() : null;
}

async function escolha(banco: FonteDeSettings, organizacao: string): Promise<string> {
  const { rows } = await banco.query("select settings from organizations where id=$1", [
    organizacao,
  ]);
  return escolhaNasSettings(rows[0]?.settings) ?? PROVEDOR_PADRAO;
}

/**
 * O `teste` só existe sob `NODE_ENV=test` (#2174). Ele grava empresas falsas com
 * telefones em formato válido de celular, e o worker aborda os candidatos por
 * WhatsApp quando a campanha é ativada. Em qualquer outro ambiente — inclusive
 * `NODE_ENV` ausente — a escolha cai no erro fechado de provedor desconhecido.
 * Lido a cada chamada, e não no carregamento do módulo, para o teste poder
 * provar o caminho de produção sem recarregar nada.
 */
function disponivelNesteAmbiente(nome: string): boolean {
  return nome !== "teste" || process.env.NODE_ENV === "test";
}

function registroDaEscolha(nome: string): RegistroDoProvedor {
  const registro = disponivelNesteAmbiente(nome) ? REGISTRO[nome] : undefined;
  if (!registro)
    throw new ProspectingError(
      `Provedor de busca desconhecido nesta organização: ${nome}. Corrija a escolha em settings.prospecting.provider.`,
    );
  return registro;
}

/** O provedor que ESTA organização vai chamar. Nenhuma outra é afetada pela escolha. */
export async function provedorDaOrganizacao(
  banco: FonteDeSettings,
  organizacao: string,
): Promise<ProvedorDeBusca> {
  return registroDaEscolha(await escolha(banco, organizacao)).provedor;
}

/**
 * A escolha desta organização exige uma credencial salva (`credential()`,
 * `store.ts`)? `false` só para o `local-http` (#2942), cuja URL vem da
 * INSTALAÇÃO. Sem escolha nenhuma, vale a Apify — que exige.
 */
export async function provedorExigeCredencialDaOrganizacao(
  banco: FonteDeSettings,
  organizacao: string,
): Promise<boolean> {
  return registroDaEscolha(await escolha(banco, organizacao)).exigeCredencialDaOrganizacao;
}

/** A régua de credencial do provedor escolhido — sem escolha, a Apify de sempre (`users/me`). */
export async function validarCredencialDaOrganizacao(
  banco: FonteDeSettings,
  organizacao: string,
  chave: string,
): Promise<void> {
  await registroDaEscolha(await escolha(banco, organizacao)).validarCredencial(chave);
}

/** A escolha desta organização busca por ponto e raio (`area-da-busca.ts`)? */
export async function provedorAceitaArea(
  banco: FonteDeSettings,
  organizacao: string,
): Promise<boolean> {
  return registroDaEscolha(await escolha(banco, organizacao)).aceitaArea;
}
