/**
 * AS METAS DE VENDEDOR AGRUPADAS POR LOJA (setor de atendimento) — a conta
 * pura do «modo TV» do Desempenho (#6429, decisão A').
 *
 * ─── Por que esta conta existe ──────────────────────────────────────────────
 *
 * O Desempenho já mostra a meta do mês contra o realizado e a projeção até o
 * fim da janela (`projetarFimDaJanela`, `lib/metrics/meta-em-valor.ts`). A TV
 * não pode ter uma segunda régua: aqui ela só AGRUPA as linhas de meta que o
 * Desempenho já calculou, por setor («loja»), e recalcula o percentual e a
 * projeção com as MESMAS funções (`progressoDaMeta` e `projetarFimDaJanela`).
 * As linhas individuais (alvo e realizado) chegam prontas; nenhum número é
 * relido nem reinventado.
 *
 * ─── Loja é setor ───────────────────────────────────────────────────────────
 *
 * O produto não tem entidade «loja»: a divisão da empresa em lojas é feita com
 * os setores de atendimento (`attendant_sectors`). Sem setor cadastrado, a
 * organização inteira é uma loja só; vendedor com meta fora de setor aparece
 * no grupo «sem loja», nunca desaparece.
 *
 * ─── Pessoa em mais de um setor: NÃO CONTA EM DOBRO ─────────────────────────
 *
 * Desde a 9062 uma pessoa pode estar em vários setores. Se a meta e as vendas
 * dela entrassem em cada setor, a soma das lojas passaria do total da empresa
 * e a mesma pessoa apareceria duas vezes. A regra é: a pessoa conta em UM só
 * setor — o primeiro em ordem de nome (e, no empate, de id), para o resultado
 * não depender da ordem em que o banco devolveu as linhas. Os demais setores
 * dela não a incluem.
 *
 * Módulo PURO: recebe linhas, devolve números.
 */
import {
  INDICADORES_DE_META,
  type IndicadorDeMeta,
  progressoDaMeta,
  projetarFimDaJanela,
} from "@/lib/metrics/meta-em-valor";

export interface MetaIndividualParaLoja {
  escopo: "empresa" | "funil" | "vendedor";
  indicador: IndicadorDeMeta;
  vendedor_id: string | null;
  alvo: number;
  realizado: number;
}

export interface SetorComMembros {
  id: string;
  name: string | null;
  membros: readonly string[];
}

export interface MetaDaLoja {
  loja_id: string | null;
  loja_nome: string | null;
  indicador: IndicadorDeMeta;
  alvo: number;
  realizado: number;
  percentual: number;
  falta: number;
  atingida: boolean;
  projecao: number | null;
}

function compararTexto(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function nomeDoSetor(setor: SetorComMembros): string {
  return (setor.name ?? "").trim();
}

/**
 * Agrupa as metas de VENDEDOR por setor, com a projeção do Desempenho.
 *
 * Metas de empresa e de funil não entram aqui: elas não pertencem a um setor e
 * continuam no painel «Meta do mês» do Desempenho.
 */
export function agruparMetasPorLoja(entrada: {
  metas: readonly MetaIndividualParaLoja[];
  setores: readonly SetorComMembros[];
  janela: { from: string; to: string };
  agora: Date;
  nomeDaOrganizacao?: string | null;
}): MetaDaLoja[] {
  const { metas, janela, agora } = entrada;

  const deVendedor = metas.filter(
    (m) =>
      m.escopo === "vendedor" &&
      typeof m.vendedor_id === "string" &&
      m.vendedor_id !== "" &&
      Number.isFinite(m.alvo) &&
      m.alvo > 0 &&
      (INDICADORES_DE_META as readonly string[]).includes(m.indicador),
  );
  if (deVendedor.length === 0) return [];

  const setoresValidos = entrada.setores
    .filter((s) => s && typeof s.id === "string" && s.id !== "")
    .slice()
    .sort((a, b) => compararTexto(nomeDoSetor(a), nomeDoSetor(b)) || compararTexto(a.id, b.id));

  // A primeira loja (em ordem determinística) "dona" de cada pessoa se a inclui
  // como membro. Quem está em dois setores só é reivindicado uma vez — é isso
  // que impede a meta e as vendas dela de contarem em dobro.
  const setorDoVendedor = new Map<string, string>();
  for (const setor of setoresValidos) {
    const membros = new Set(setor.membros.filter((id) => typeof id === "string" && id !== ""));
    for (const id of membros) {
      if (!setorDoVendedor.has(id)) setorDoVendedor.set(id, setor.id);
    }
  }

  interface Grupo {
    loja_id: string | null;
    loja_nome: string | null;
    vendedores: Set<string>;
  }
  const grupos: Grupo[] = [];

  if (setoresValidos.length === 0) {
    grupos.push({
      loja_id: null,
      loja_nome: entrada.nomeDaOrganizacao?.trim() || null,
      vendedores: new Set(deVendedor.map((m) => m.vendedor_id as string)),
    });
  } else {
    for (const setor of setoresValidos) {
      const doSetor = new Set<string>();
      for (const meta of deVendedor) {
        const vendedor = meta.vendedor_id as string;
        if (setorDoVendedor.get(vendedor) === setor.id) doSetor.add(vendedor);
      }
      // Setor sem vendedor com meta não tem alvo: não vira linha de meta.
      if (doSetor.size === 0) continue;
      grupos.push({
        loja_id: setor.id,
        loja_nome: nomeDoSetor(setor) || null,
        vendedores: doSetor,
      });
    }
    const semLoja = new Set<string>();
    for (const meta of deVendedor) {
      const vendedor = meta.vendedor_id as string;
      if (!setorDoVendedor.has(vendedor)) semLoja.add(vendedor);
    }
    if (semLoja.size > 0) {
      grupos.push({ loja_id: null, loja_nome: null, vendedores: semLoja });
    }
  }

  const saida: MetaDaLoja[] = [];
  for (const grupo of grupos) {
    for (const indicador of INDICADORES_DE_META) {
      const doGrupo = deVendedor.filter(
        (m) => m.indicador === indicador && grupo.vendedores.has(m.vendedor_id as string),
      );
      if (doGrupo.length === 0) continue;
      const alvo = doGrupo.reduce((soma, m) => soma + Math.round(m.alvo), 0);
      const realizado = doGrupo.reduce((soma, m) => soma + (Number.isFinite(m.realizado) ? m.realizado : 0), 0);
      const progresso = progressoDaMeta({ alvo, realizado });
      saida.push({
        loja_id: grupo.loja_id,
        loja_nome: grupo.loja_nome,
        indicador,
        alvo,
        realizado,
        percentual: progresso.percentual,
        falta: progresso.falta,
        atingida: progresso.atingida,
        projecao: projetarFimDaJanela({ realizado, janela, agora }),
      });
    }
  }

  return saida.sort(
    (a, b) =>
      compararTexto(a.loja_nome ?? "\uffff", b.loja_nome ?? "\uffff") ||
      INDICADORES_DE_META.indexOf(a.indicador) - INDICADORES_DE_META.indexOf(b.indicador),
  );
}
