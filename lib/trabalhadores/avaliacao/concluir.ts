import type { ChaveDeMetrica, GRAUS_DE_EVIDENCIA, RECOMENDACOES, RetratoDeMetrica } from "../contratos";
import type { Ressalva } from "../metricas/definicoes";
import { ehDeGrupo } from "./grupo";

type Retrato = Pick<RetratoDeMetrica, "metrica" | "valor" | "numerador" | "denominador" | "unidade">;
export interface Conclusao {
  situacao: "medida" | "sem_dado";
  grau: (typeof GRAUS_DE_EVIDENCIA)[number];
  /** Nula: sem comparação, o número é mostrado e a decisão é da pessoa. */
  recomendacao: (typeof RECOMENDACOES)[number] | null;
  ressalvas: Ressalva[];
}

/** Menos que isso, uma pessoa a mais muda a taxa em mais de dez pontos. */
const BASE_MINIMA = 10;
const PIORA = 0.2;
const DESCADASTRO_ALTO = 0.05;
const MENOR_E_MELHOR: ReadonlySet<ChaveDeMetrica> = new Set([
  "passados_para_pessoa", "perdidos_no_periodo", "espera_por_resposta_p90", "clientes_aguardando", "negocios_sem_proximo_passo",
  "faltas_na_agenda",
]);

/** Taxa quando há denominador, para uma semana mais cheia não parecer pior; senão, o próprio número. */
const comparavel = (r: Retrato): number | null =>
  r.valor === null ? null : r.unidade === "contagem" && r.denominador ? r.valor / r.denominador : r.valor;
const base = (r: Retrato): number => r.denominador ?? r.numerador ?? r.valor ?? 0;

/** O que o número permite dizer. Nunca que a mudança causou: `sem_causa` vai em toda conclusão. */
export function concluir(resultado: Retrato, referencia: Retrato | null, reversivel: boolean): Conclusao {
  const depois = comparavel(resultado);
  if (depois === null) return { situacao: "sem_dado", grau: "insuficiente", recomendacao: "esperar", ressalvas: ["sem_causa"] };
  const medida = (grau: Conclusao["grau"], recomendacao: Conclusao["recomendacao"], ...ressalvas: Ressalva[]): Conclusao => ({
    situacao: "medida", grau, recomendacao, ressalvas: [...ressalvas, "sem_causa"],
  });
  if (ehDeGrupo(resultado.metrica)) {
    if (base(resultado) < BASE_MINIMA) return medida("insuficiente", null, "grupo_pequeno");
    const ruim = resultado.metrica === "descadastros_no_grupo" ? depois >= DESCADASTRO_ALTO : depois === 0;
    return medida("observado", ruim ? "ajustar" : null, "sem_comparacao");
  }
  const antes = referencia && comparavel(referencia);
  if (referencia === null || antes === null) return medida("observado", null, "sem_comparacao");
  if (Math.max(base(resultado), base(referencia)) < BASE_MINIMA || base(resultado) === 0) return medida("insuficiente", "esperar", "sem_base");
  const variacao = antes === 0 ? Math.sign(depois) : (depois - antes) / antes;
  const piorou = (MENOR_E_MELHOR.has(resultado.metrica) ? variacao : -variacao) >= PIORA;
  return medida("comparado", !piorou ? "manter" : reversivel ? "reverter" : "ajustar");
}
