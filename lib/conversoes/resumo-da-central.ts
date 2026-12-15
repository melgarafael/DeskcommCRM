/**
 * A Central de Controle das conversões — o resumo numérico do livro-razão.
 *
 * A tela `settings/conversoes` já mostrava o livro (histórico) e o que FALTOU
 * reportar (pendências), mas não a visão de conjunto: quantas conversões
 * foram entregues, quantas falharam, quantas esperam a plataforma, em
 * qual canal (Meta/Google), em quantos negócios distintos, e se a
 * credencial de cada canal ainda está viva. É a visão que um dono de
 * tráfego abre primeiro, e era exatamente a peça ausente (gap G8).
 *
 * ⚠️ MESMA FONTE QUE A TELA EXISTENTE. O resumo lê o MESMO livro-razão
 * (`ad_conversion_dispatches`), reusa a MESMA semântica de situação do
 * `historico.ts` (`situacaoDaLinha` — uma regra, não duas) e a MESMA
 * leitura de credencial de `credenciais-de-leitura.ts` /
 * `google/estado-da-conexao.ts`. A linha do livro é única por
 * (organização, lead, evento), então o "total" é a contagem de
 * conversões distintas por definição.
 *
 * Puro de propósito: `montarResumoDaCentral` recebe as linhas já lidas e
 * devolve o resumo sem tocar o banco — é isso que a prova em
 * `resumo-da-central.test.ts` cobre (o mesmo desenho de
 * `gasto-de-campanha.ts`). O reader `lerResumoDaCentral` é a colagem
 * das consultas, e só ele conhece o banco.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  existeConexaoDeLeitura,
  lerCredencialDeLeitura,
} from "@/lib/plataformas-de-anuncio/credenciais-de-leitura";
import { lerEstadoDaConexaoGoogle } from "@/lib/plataformas-de-anuncio/google/estado-da-conexao";
import { lerPaginado } from "@/lib/supabase/pagina";
import { situacaoDaLinha, type Situacao } from "./historico";

/** A situação como quem opera lê — é o `Situacao` do `historico.ts`, sem o filtro `"todas"`. */
export type SituacaoDeEnvio = Exclude<Situacao, "todas">;

/** O que a KPI precisa de uma linha do livro — nada além. */
export interface LinhaDoLivro {
  plataforma: string;
  status: string;
  motivo: string | null;
  leadId: string;
  tentadoEm: string;
}

export interface TotaisPorSituacao {
  entregue: number;
  falha: number;
  aguardando: number;
  naoEnviado: number;
}

/** A chave do vocabulário da situação (`historico.ts`) no contador local. */
const CHAVE_POR_SITUACAO: Record<SituacaoDeEnvio, keyof TotaisPorSituacao> = {
  entregue: "entregue",
  falha: "falha",
  aguardando: "aguardando",
  nao_enviado: "naoEnviado",
};

/** A saúde da credencial de cada canal, na língua da KPI. */
export type SaudeDoCanal = "vivo" | "sem_conexao" | "cifra_indisponivel";

export interface ResumoDaPlataforma extends TotaisPorSituacao {
  plataforma: string;
  /** Conversões distintas (linhas do livro, pelo índice único). */
  total: number;
  /** Negócios distintos a quem uma conversão se ligou, neste canal. */
  negociosDistintos: number;
  /** O mais recente `attempted_at` do canal — null quando ainda não houve envio. */
  ultimoTentadoEm: string | null;
}

export interface ResumoDaCentral {
  porPlataforma: ResumoDaPlataforma[];
  totais: TotaisPorSituacao & {
    total: number;
    /** A união dos negócios dos dois canais — o mesmo lead em ambos vale 1. */
    negociosDistintos: number;
    /** O mais recente `attempted_at` de todo o livro — o "última atividade". */
    ultimoTentadoEm: string | null;
  };
  /** A saúde da credencial de cada canal, independente do livro. */
  canais: {
    meta: SaudeDoCanal;
    google: SaudeDoCanal;
  };
}

/** A situação de uma linha — delega à regra do `historico.ts`, uma só fonte. */
export function situacaoDoEnvio(status: string, motivo: string | null): SituacaoDeEnvio {
  return situacaoDaLinha(status, motivo) as SituacaoDeEnvio;
}

/**
 * O resumo a partir das linhas lidas + a saúde dos canais.
 *
 * A soma de "negócios distintos" NO TOTAL é a união dos dois canais: o
 * mesmo lead que converteu em Meta e em Google conta 1 nos totais, e 1
 * em cada canal. O "última atividade" global é o mais recente
 * `attempted_at` de todo o livro — a marca de "quando a integração
 * mexeu por último" na Central.
 */
export function montarResumoDaCentral(
  linhas: readonly LinhaDoLivro[],
  canais: ResumoDaCentral["canais"],
): ResumoDaCentral {
  const porPlataforma = new Map<string, ResumoDaPlataforma>();
  const negociosUnicos = new Set<string>();
  const negociosPorPlataforma = new Map<string, Set<string>>();
  const totais: TotaisPorSituacao = {
    entregue: 0,
    falha: 0,
    aguardando: 0,
    naoEnviado: 0,
  };
  let ultimoTentadoEm: string | null = null;

  for (const linha of linhas) {
    let resumo = porPlataforma.get(linha.plataforma);
    if (!resumo) {
      resumo = {
        plataforma: linha.plataforma,
        entregue: 0,
        falha: 0,
        aguardando: 0,
        naoEnviado: 0,
        total: 0,
        negociosDistintos: 0,
        ultimoTentadoEm: null,
      };
      porPlataforma.set(linha.plataforma, resumo);
    }

    let negocios = negociosPorPlataforma.get(linha.plataforma);
    if (!negocios) {
      negocios = new Set();
      negociosPorPlataforma.set(linha.plataforma, negocios);
    }

    const chave = CHAVE_POR_SITUACAO[situacaoDoEnvio(linha.status, linha.motivo)];
    resumo[chave] += 1;
    resumo.total += 1;
    totais[chave] += 1;
    negociosUnicos.add(linha.leadId);
    negocios.add(linha.leadId);

    if (resumo.ultimoTentadoEm === null || linha.tentadoEm > resumo.ultimoTentadoEm) {
      resumo.ultimoTentadoEm = linha.tentadoEm;
    }
    if (ultimoTentadoEm === null || linha.tentadoEm > ultimoTentadoEm) {
      ultimoTentadoEm = linha.tentadoEm;
    }
  }

  for (const [plataforma, resumo] of porPlataforma) {
    resumo.negociosDistintos = negociosPorPlataforma.get(plataforma)?.size ?? 0;
  }

  const ordenadas = [...porPlataforma.values()].sort((a, b) =>
    a.plataforma.localeCompare(b.plataforma),
  );

  return {
    porPlataforma: ordenadas,
    totais: {
      ...totais,
      total: linhas.length,
      negociosDistintos: negociosUnicos.size,
      ultimoTentadoEm,
    },
    canais,
  };
}

/** As linhas do livro-razão da organização, paginadas com o fim provado
 *  (o mesmo `lerPaginado` da rota de campanha, `campaign-metrics/route.ts`).
 *  O PostgREST corta em 1.000 por chamada e não avisa; `truncado` é a
 *  honradez de mostrar só o que a leitura alcançou. */
async function lerLinhasDoLivro(
  admin: SupabaseClient,
  organizationId: string,
): Promise<{ linhas: LinhaDoLivro[]; truncado: boolean }> {
  const { linhas: cruas, truncado } = await lerPaginado(
    (inicio, fim) =>
      admin
        .from("ad_conversion_dispatches")
        .select("platform, status, reason, lead_id, attempted_at")
        .eq("organization_id", organizationId)
        .order("attempted_at", { ascending: true })
        .order("id", { ascending: true })
        .range(inicio, fim),
  );
  const linhas: LinhaDoLivro[] = cruas.map((bruto) => {
    const l = bruto as {
      platform: string;
      status: string;
      reason: string | null;
      lead_id: string;
      attempted_at: string;
    };
    return {
      plataforma: l.platform,
      status: l.status,
      motivo: l.reason,
      leadId: l.lead_id,
      tentadoEm: l.attempted_at,
    };
  });
  // `truncado` vale quando o livro tem mais linhas do que a leitura alcançou;
  // a contagem segue honesta sobre o que leu (igual à rota de campanha).
  return { linhas, truncado };
}

/**
 * O reader da Central: livro-razão + saúde da credencial de cada canal.
 *
 * Falha de CREDENCIAL não derruba o resumo — é a KPI de "canal vivo"
 * que existe para mostrá-la. `existeConexaoDeLeitura` devolve
 * conectado/desconectado sem decifrar; só a decifração é que descobre
 * o caso raro de instalação sem chave mestra (`cifra_indisponivel`).
 */
export async function lerResumoDaCentral(
  admin: SupabaseClient,
  organizationId: string,
): Promise<ResumoDaCentral & { truncado: boolean }> {
  const [livro, meta, google] = await Promise.all([
    lerLinhasDoLivro(admin, organizationId),
    (async (): Promise<SaudeDoCanal> => {
      const existe = await existeConexaoDeLeitura(admin, organizationId, "meta_ads");
      if (!existe.conectada) return "sem_conexao";
      const leu = await lerCredencialDeLeitura(admin, organizationId, "meta_ads");
      if (leu.ok) return "vivo";
      return leu.motivo === "cifra_indisponivel" ? "cifra_indisponivel" : "sem_conexao";
    })(),
    (async (): Promise<SaudeDoCanal> => {
      const estado = await lerEstadoDaConexaoGoogle(admin, organizationId);
      // "vivo" = há linha de conexão + refresh token: o mesmo teste que a
      // aba Configuração usa para decidir se mostra "Conectar com Google".
      return estado.temRefreshToken ? "vivo" : "sem_conexao";
    })(),
  ]);

  return {
    ...montarResumoDaCentral(livro.linhas, { meta, google }),
    truncado: livro.truncado,
  };
}
