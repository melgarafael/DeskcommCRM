import type { ChaveDeMetrica, GRAUS_DE_EVIDENCIA, RECOMENDACOES, RetratoDeMetrica } from "../contratos";
import type { Ressalva } from "../metricas/definicoes";
import { ehDeGrupo } from "./grupo";

type Retrato = Pick<RetratoDeMetrica, "metrica" | "valor" | "numerador" | "denominador">;
export interface Conclusao {
  situacao: "medida" | "sem_dado";
  grau: (typeof GRAUS_DE_EVIDENCIA)[number];
  /** Nula: sem comparação ou sem teste, o número é mostrado e a decisão é da pessoa. */
  recomendacao: (typeof RECOMENDACOES)[number] | null;
  /** Só o que passou do limite e não cabe no acaso. Nulo não quer dizer que ficou igual. */
  efeito: "piorou" | "melhorou" | null;
  ressalvas: Ressalva[];
}

/** Menos que isso, uma pessoa a mais muda a taxa em mais de dez pontos. */
const BASE_MINIMA = 10;
const VARIACAO = 0.2;
/** Sem efeito nenhum, uma diferença deste tamanho para este lado apareceria em menos de uma medição em vinte. */
const ACASO = 0.05;
const DESCADASTRO_ALTO = 0.05;
const MENOR_E_MELHOR: ReadonlySet<ChaveDeMetrica> = new Set([
  "passados_para_pessoa", "perdidos_no_periodo", "espera_por_resposta_p90", "clientes_aguardando", "negocios_sem_proximo_passo",
  "faltas_na_agenda",
]);

/**
 * O que cada número é, para saber se a diferença cabe no acaso. `proporcao`: tantos de tantos. `taxa`: vezes por atendimento, e a
 * mesma conversa pode contar mais de uma. `contagem`: quantos em dois períodos do mesmo tamanho. Fora daqui não há teste: do
 * tempo só se guarda o percentil, e a fila do momento é a mesma gente nos dois retratos, sem total para comparar.
 */
const TIPO: Partial<Record<ChaveDeMetrica, "proporcao" | "taxa" | "contagem">> = {
  conversao_dos_criados: "proporcao", taxa_de_fechamento: "proporcao", negocios_sem_proximo_passo: "proporcao", faltas_na_agenda: "proporcao",
  passados_para_pessoa: "taxa",
  atendimentos: "contagem", negocios_criados: "contagem", ganhos_no_periodo: "contagem", perdidos_no_periodo: "contagem",
};

interface Lado {
  casos: number;
  total: number;
}
const lnCombinacoes = (n: number, k: number): number => {
  let soma = 0;
  for (let i = 1; i <= k; i += 1) soma += Math.log((n - k + i) / i);
  return soma;
};
/** Soma da cauda, do termo `de` em diante, cada um saindo do anterior. */
const cauda = (lnPrimeiro: number, de: number, ate: number, razao: (k: number) => number): number => {
  let termo = Math.exp(lnPrimeiro);
  let soma = termo;
  for (let k = de; k < ate; k += 1) soma += termo *= razao(k);
  return soma;
};
/** Chance de `casos` ou mais em `n`, com chance `p` cada um. */
const binomial = (casos: number, n: number, p: number): number =>
  cauda(lnCombinacoes(n, casos) + casos * Math.log(p) + (n - casos) * Math.log1p(-p), casos, n, (k) => ((n - k) / (k + 1)) * (p / (1 - p)));
/** Teste exato de Fisher: chance de o lado `a` ficar com tantos casos ou mais, se os dois lados fossem iguais. */
const fisher = (a: Lado, b: Lado): number => {
  const casos = a.casos + b.casos;
  return cauda(
    lnCombinacoes(a.total, a.casos) + lnCombinacoes(b.total, b.casos) - lnCombinacoes(a.total + b.total, casos),
    a.casos, Math.min(a.total, casos), (k) => ((a.total - k) * (casos - k)) / ((k + 1) * (b.total - casos + k + 1)),
  );
};
/**
 * A diferença entre o lado que ficou maior e o outro cabe no acaso? Taxa e contagem usam o teste exato de duas contagens (Poisson).
 * ponytail: conta cada caso como independente; poucas conversas passadas muitas vezes parecem mais certeza do que são. Contar
 * conversas, e não vezes, resolveria.
 */
const cabeNoAcaso = (tipo: "proporcao" | "taxa" | "contagem", maior: Lado, menor: Lado): boolean =>
  (tipo === "proporcao"
    ? fisher(maior, menor)
    : binomial(maior.casos, maior.casos + menor.casos, maior.total / (maior.total + menor.total))) >= ACASO;

const taxa = (l: Lado): number => l.casos / l.total;

/** O que o número permite dizer. Nunca que a mudança causou: `sem_causa` vai em toda conclusão. */
export function concluir(resultado: Retrato, referencia: Retrato | null, reversivel: boolean): Conclusao {
  if (resultado.valor === null) {
    return { situacao: "sem_dado", grau: "insuficiente", recomendacao: "esperar", efeito: null, ressalvas: ["sem_causa"] };
  }
  const medida = (
    grau: Conclusao["grau"], recomendacao: Conclusao["recomendacao"], ressalva: Ressalva | null, efeito: Conclusao["efeito"] = null,
  ): Conclusao => ({ situacao: "medida", grau, recomendacao, efeito, ressalvas: [...(ressalva ? [ressalva] : []), "sem_causa"] });

  if (ehDeGrupo(resultado.metrica)) {
    const { numerador, denominador } = resultado;
    if (numerador === null || denominador === null || denominador < BASE_MINIMA) return medida("insuficiente", null, "grupo_pequeno");
    if (resultado.metrica !== "descadastros_no_grupo") return medida("observado", numerador === 0 ? "ajustar" : null, "sem_comparacao");
    // Sem período anterior, o descadastro se compara com o limite: só é piora quando passa dele além do acaso.
    const alto = numerador / denominador >= DESCADASTRO_ALTO;
    const piorou = alto && binomial(numerador, denominador, DESCADASTRO_ALTO) < ACASO;
    return medida("observado", alto ? "ajustar" : null, "sem_comparacao", piorou ? "piorou" : null);
  }
  if (referencia === null || referencia.valor === null) return medida("observado", null, "sem_comparacao");

  const tipo = TIPO[resultado.metrica];
  const lado = (r: Retrato): Lado | null => {
    const total = tipo === "contagem" ? 1 : r.denominador;
    return r.numerador === null || total === null ? null : { casos: r.numerador, total };
  };
  const [antes, depois] = [lado(referencia), lado(resultado)];
  if (!tipo || !antes || !depois) return medida("observado", null, "sem_teste");
  // Na contagem não há total: zero de um lado é resultado, e basta o outro ter casos bastantes.
  const base = tipo === "contagem" ? Math.max(antes.casos, depois.casos) : Math.min(antes.total, depois.total);
  if (base < BASE_MINIMA) return medida("insuficiente", "esperar", "sem_base");

  const diferenca = taxa(depois) - taxa(antes);
  if (diferenca === 0 || Math.abs(diferenca) < VARIACAO * taxa(antes)) return medida("comparado", "manter", null);
  const subiu = diferenca > 0;
  if (subiu ? cabeNoAcaso(tipo, depois, antes) : cabeNoAcaso(tipo, antes, depois)) return medida("insuficiente", "esperar", "pode_ser_acaso");
  return subiu === MENOR_E_MELHOR.has(resultado.metrica)
    ? medida("comparado", reversivel ? "reverter" : "ajustar", null, "piorou")
    : medida("comparado", "manter", null, "melhorou");
}
