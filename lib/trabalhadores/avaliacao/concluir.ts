import type { ChaveDeMetrica, GRAUS_DE_EVIDENCIA, RECOMENDACOES, RetratoDeMetrica } from "../contratos";
import { RESSALVA, type Ressalva } from "../metricas/definicoes";
import { ehDeGrupo } from "./grupo";

type Retrato = Pick<RetratoDeMetrica, "metrica" | "valor" | "numerador" | "denominador" | "conversas" | "de" | "ate" | "ressalvas">;
export interface Conclusao {
  situacao: "medida" | "sem_dado";
  grau: (typeof GRAUS_DE_EVIDENCIA)[number];
  /** Nula: sem comparação ou sem teste, o número é mostrado e a decisão é da pessoa. */
  recomendacao: (typeof RECOMENDACOES)[number] | null;
  /** Só o que passou do limite e não cabe no acaso. */
  piorou: boolean;
  ressalvas: Ressalva[];
}

/** Menos que isso, uma pessoa a mais muda a taxa em mais de dez pontos. */
const BASE_MINIMA = 10;
/** Num grupo menor, ninguém responder ainda é comum. */
const GRUPO_PARA_ZERO = 30;
const SEMANA_MS = 7 * 86_400_000;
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
 * tempo só se guarda o percentil, e o que é do momento tem o "antes" tirado com a mudança já aplicada.
 */
const TIPO: Partial<Record<ChaveDeMetrica, "proporcao" | "taxa" | "contagem">> = {
  conversao_dos_criados: "proporcao", taxa_de_fechamento: "proporcao", faltas_na_agenda: "proporcao",
  passados_para_pessoa: "taxa",
  atendimentos: "contagem", negocios_criados: "contagem", ganhos_no_periodo: "contagem", perdidos_no_periodo: "contagem",
};

interface Lado {
  casos: number;
  total: number;
}
interface Medido extends Lado {
  /** O que entra no teste. Passagem repetida da mesma conversa não é um caso a mais: conta a conversa. */
  amostra: Lado;
}
const taxa = (l: Lado): number => l.casos / l.total;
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
 * Se só as repetições cresceram, a amostra não vai para o mesmo lado, e não há piora a afirmar.
 */
const cabeNoAcaso = (tipo: "proporcao" | "taxa" | "contagem", maior: Lado, menor: Lado): boolean =>
  taxa(maior) <= taxa(menor) || (tipo === "proporcao"
    ? fisher(maior, menor)
    : binomial(maior.casos, maior.casos + menor.casos, maior.total / (maior.total + menor.total))) >= ACASO;

/** O que o número permite dizer. Nunca que a mudança causou: `sem_causa` vai em toda conclusão. */
export function concluir(resultado: Retrato, referencia: Retrato | null, reversivel: boolean): Conclusao {
  if (resultado.valor === null) {
    return { situacao: "sem_dado", grau: "insuficiente", recomendacao: "esperar", piorou: false, ressalvas: ["sem_causa"] };
  }
  const medida = (
    grau: Conclusao["grau"], recomendacao: Conclusao["recomendacao"], ressalva: Ressalva | null, piorou = false,
  ): Conclusao => ({ situacao: "medida", grau, recomendacao, piorou, ressalvas: [...(ressalva ? [ressalva] : []), "sem_causa"] });

  if (ehDeGrupo(resultado.metrica)) {
    const { numerador, denominador } = resultado;
    if (numerador === null || denominador === null || denominador < BASE_MINIMA) return medida("insuficiente", null, "grupo_pequeno");
    const acaso = medida("insuficiente", "esperar", "pode_ser_acaso");
    if (resultado.metrica !== "descadastros_no_grupo") {
      if (numerador > 0) return medida("observado", null, "sem_comparacao");
      return denominador >= GRUPO_PARA_ZERO ? medida("observado", "ajustar", "sem_comparacao") : acaso;
    }
    // Sem período anterior, o descadastro se compara com o limite: só é piora quando passa dele além do acaso.
    if (numerador / denominador < DESCADASTRO_ALTO) return medida("observado", null, "sem_comparacao");
    return binomial(numerador, denominador, DESCADASTRO_ALTO) < ACASO ? medida("observado", "ajustar", "sem_comparacao", true) : acaso;
  }
  if (referencia === null || referencia.valor === null) return medida("observado", null, "sem_comparacao");

  // Um lado contado só em parte parece menor do que foi.
  if ([referencia, resultado].some((r) => r.ressalvas.includes(RESSALVA.registro_comecou_depois))) {
    return medida("observado", null, "registro_comecou_depois");
  }

  // Contagem sem total: fora de semanas inteiras, um lado pode ter mais fim de semana do que o outro.
  const semanas = (Date.parse(resultado.ate) - Date.parse(resultado.de)) % SEMANA_MS === 0;
  const tipo = TIPO[resultado.metrica] === "contagem" && !semanas ? undefined : TIPO[resultado.metrica];
  const lado = (r: Retrato): Medido | null => {
    const total = tipo === "contagem" ? 1 : r.denominador;
    const casos = tipo === "taxa" ? (r.conversas ?? null) : r.numerador;
    return r.numerador === null || total === null || casos === null ? null : { casos: r.numerador, total, amostra: { casos, total } };
  };
  const [antes, depois] = [lado(referencia), lado(resultado)];
  if (!tipo || !antes || !depois) return medida("observado", null, "sem_teste");
  // Na contagem não há total: zero de um lado é resultado, e basta o outro ter casos bastantes.
  const base = tipo === "contagem" ? Math.max(antes.casos, depois.casos) : Math.min(antes.total, depois.total);
  if (base < BASE_MINIMA) return medida("insuficiente", "esperar", "sem_base");

  const diferenca = taxa(depois) - taxa(antes);
  if (diferenca === 0 || Math.abs(diferenca) < VARIACAO * taxa(antes)) return medida("comparado", "manter", null);
  const subiu = diferenca > 0;
  const [maior, menor] = subiu ? [depois, antes] : [antes, depois];
  if (cabeNoAcaso(tipo, maior.amostra, menor.amostra)) return medida("insuficiente", "esperar", "pode_ser_acaso");
  return subiu === MENOR_E_MELHOR.has(resultado.metrica)
    ? medida("comparado", reversivel ? "reverter" : "ajustar", null, true)
    : medida("comparado", "manter", null);
}
