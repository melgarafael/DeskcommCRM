import "server-only";
import type { ContextoPlano } from "./preparar-plano";
import { Impedimento } from "./preparar-plano";
import { listarProgresso, retomarPlano } from "./progresso-do-plano";

export async function consultarRevisoesDaConversa(c: ContextoPlano, abrir: boolean) {
  const itens = await listarProgresso(c);
  const abertas = itens.filter((item) => !item.concluido && !item.encerrado);
  const unica = abertas.length === 1 ? abertas[0] : undefined;
  const resumo = {
    revisoes_abertas: abertas.length,
    revisoes_concluidas: itens.filter((item) => item.concluido).length,
    ...(unica && {
      passos_conferidos: unica.salvos,
      total_de_passos: unica.total,
      pendente_de_conferencia: unica.incerto,
    }),
  };
  if (!abrir) return { resumo };
  if (!unica) {
    throw new Impedimento(
      abertas.length
        ? "Há mais de uma revisão pendente. Abra Revisões salvas e escolha a que deseja retomar."
        : "Não há uma revisão pendente para retomar.",
    );
  }
  const recuperada = await retomarPlano(c, unica.id);
  return {
    resumo: {
      ...resumo,
      passos_conferidos: recuperada.plano.dados.conferidos.length,
      total_de_passos: recuperada.plano.dados.passos.length,
      pendente_de_conferencia: recuperada.incerto,
    },
    recuperada,
  };
}
