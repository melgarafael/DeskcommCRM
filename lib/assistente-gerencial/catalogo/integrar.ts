import "server-only";
import { assinarPlano } from "../assinatura-do-plano";
import { Impedimento, mudou, type ContextoPlano } from "../preparar-plano";
import type { DadosDoPlano as Dados, Passo as PassoComum } from "../plano";
import { dadosDoPlano, type Plano, type Passo } from "./plano";
import { conferirCatalogoDoPlano } from "./catalogo-do-operador";

// O contrato interno descreve os recursos. A assinatura e o progresso
// pertencem à mesma revisão que a janela já usa para tarefas e implantação.
const envolver = (acao: Passo) => ({ tipo: "catalogo" as const, acao });
export function integrarRevisao({ dados: d }: Plano) {
  return assinarPlano({
    org: d.org,
    usuario: d.usuario,
    id: d.id,
    vence: d.vence,
    fuso: d.fuso,
    publico: null,
    catalogo: { objetivo: d.objetivo, publico: d.publico },
    passos: d.passos.map(envolver),
    conferidos: d.conferidos,
  });
}
export function dadosDoCatalogo(d: Dados) {
  if (!d.catalogo || d.publico || d.dependencias) throw new Impedimento(mudou);
  const dados = dadosDoPlano.parse({
    org: d.org,
    usuario: d.usuario,
    id: d.id,
    vence: d.vence,
    fuso: d.fuso,
    ...d.catalogo,
    via_catalogo: true,
    conferidos: d.conferidos,
    passos: d.passos.map((p) => {
      if (p.tipo !== "catalogo") throw new Impedimento(mudou);
      return p.acao;
    }),
  });
  return dados;
}
async function abrir(c: ContextoPlano, d: Dados) {
  if (d.org !== c.org || d.usuario !== c.usuario) throw new Impedimento(mudou);
  const dados = dadosDoCatalogo(d);
  await conferirCatalogoDoPlano(c, dados);
  return dados;
}
export async function revisarCatalogo(
  c: ContextoPlano,
  d: Dados,
  incerto: boolean,
  renovar: boolean,
): Promise<PassoComum[]> {
  const dados = await abrir(c, d);
  const { revisarPendentes } = await import("./executar-plano");
  return (await revisarPendentes(c, dados, incerto, renovar)).map(envolver);
}
export async function executarCatalogo(
  c: ContextoPlano,
  d: Dados,
  confirmado: boolean,
  origem: string,
) {
  const dados = await abrir(c, d);
  const { avancar } = await import("./executar-plano");
  const resultado = integrarRevisao(await avancar(c, dados, confirmado, origem));
  return d.jornada || d.revisoes_do_pedido
    ? assinarPlano({
        ...resultado.dados,
        jornada: d.jornada,
        revisoes_do_pedido: d.revisoes_do_pedido,
      })
    : resultado;
}
