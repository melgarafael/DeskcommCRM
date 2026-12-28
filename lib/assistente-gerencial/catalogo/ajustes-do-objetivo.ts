import "server-only";
import { z } from "zod";
import { ajusteDocumento, ajusteDiagnostico } from "./oportunidade-schema";
import { proporOportunidade, type FontesDaOportunidade } from "./oportunidade-do-operador";
import { ajusteTarefa } from "./tarefas-da-equipe-schema";
import type { TarefasConsultadas } from "./tarefas-da-equipe";
import { proporEdicao } from "./editar-tarefa";
import { proporAcaoCampanha } from "./acao-de-campanha";
import { proporAgenda } from "./agenda-do-operador";
import { pedidoAgenda } from "./agenda-do-operador-schema";
import { acaoCampanha, selecionarProspeccao } from "./cadastro-comercial-schema";
import { pedidoDeSetor } from "./gestao-da-empresa-schema";
import { proporResponsavel } from "./responsavel-da-agenda";
import { proporSelecao } from "./selecao-da-prospeccao";
import { proporSetor } from "./setor-da-equipe";
import type { Operacao } from "./operacoes-revisaveis";
import type { ContextoPlano } from "./preparar-plano";

const nome = z.string().trim().min(1).max(200);
export const ajusteDoObjetivo = z.discriminatedUnion("tipo", [
  ajusteDocumento,
  ajusteDiagnostico,
  ajusteTarefa,
  z.strictObject({ tipo: z.literal("editar_setor"), pedido: pedidoDeSetor }),
  z.strictObject({ tipo: z.literal("responsavel_do_tipo"), agendamento: nome, pessoa: nome }),
  z.strictObject({ tipo: z.literal("compromisso"), pedido: pedidoAgenda }),
  z.strictObject({ tipo: z.literal("selecao_prospeccao"), pedido: selecionarProspeccao }),
  z.strictObject({ tipo: z.literal("acao_campanha"), nome: nome.max(160), acao: acaoCampanha }),
]);
type Ajuste = z.infer<typeof ajusteDoObjetivo>;

export function operacaoDoAjuste(ajuste: Ajuste): Operacao {
  if (ajuste.tipo === "compromisso") return ajuste.pedido.acao;
  if (ajuste.tipo === "acao_campanha")
    return ajuste.acao === "preparar" ? "preparar_publico" : "iniciar_campanha";
  return ajuste.tipo;
}

export function proporAjuste(
  c: ContextoPlano,
  ajuste: Ajuste,
  tarefas?: TarefasConsultadas,
  fuso?: string,
  fontes?: FontesDaOportunidade,
) {
  switch (ajuste.tipo) {
    case "sugerir_campo":
    case "diagnostico_comercial":
      return proporOportunidade(c, ajuste, fontes);
    case "editar_tarefa":
      return proporEdicao(c, ajuste, tarefas, fuso);
    case "editar_setor":
      return proporSetor(c, ajuste.pedido);
    case "responsavel_do_tipo":
      return proporResponsavel(c, ajuste.agendamento, ajuste.pessoa);
    case "compromisso":
      return proporAgenda(c, ajuste.pedido);
    case "selecao_prospeccao":
      return proporSelecao(c, ajuste.pedido);
    case "acao_campanha":
      return proporAcaoCampanha(c, ajuste.nome, ajuste.acao);
  }
}
