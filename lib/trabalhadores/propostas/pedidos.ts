type Objeto = Record<string, unknown>;
const objeto = (v: unknown): Objeto => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Objeto) : {});
const lista = (v: unknown): Objeto[] => (Array.isArray(v) ? v.map(objeto) : []);

/** O nome do campo no pedido → o nome dele no item. Os outros campos têm o mesmo nome dos dois lados. */
const CAMPO_DA_ETAPA: Record<string, string> = {
  nome: "name",
  descricao: "description",
  probabilidade: "win_probability",
  horas: "expected_duration_hours",
  avisar_equipe: "avisar_na_central",
  agente_id: "agent_id",
};
/** `tipo: "aberta"` é o que o esquema grava quando ninguém diz nada: não prova pedido. */
const TIPO_DA_ETAPA: Record<string, string> = { ganho: "is_won", perda: "is_lost" };

/** O rascunho pedido aparece no item como "ligado: não". */
const doRetorno = (r: Objeto): string[] => Object.keys(r).map((c) => (c === "publicar" ? "is_active" : c));

const daEtapa = ({ tipo, ...e }: Objeto): string[] => [
  ...Object.keys(e).map((c) => CAMPO_DA_ETAPA[c] ?? c),
  ...(typeof tipo === "string" && TIPO_DA_ETAPA[tipo] ? [TIPO_DA_ETAPA[tipo]] : []),
];
const doFunil = (f: Objeto): string[] => [
  ...Object.keys(f),
  ...lista(f.etapas).flatMap((e, n) => daEtapa(e).map((c) => `etapas.${n}.${c}`)),
];

/** O pedido de cada item novo, por tipo e na ordem em que a prévia os monta. */
function porTipo(operacao: string, conteudo: Objeto): Record<string, string[][]> {
  if (operacao === "operacao.montar") {
    return {
      ...(conteudo.funil ? { funil: [doFunil(objeto(conteudo.funil))] } : {}),
      tipo_de_agendamento: lista(conteudo.tipos_de_agendamento).map((x) => Object.keys(objeto(x.criar))),
      fluxo_de_retorno: lista(conteudo.retornos).map(doRetorno),
      ...(conteudo.agente ? { agente: [Object.keys(objeto(conteudo.agente))] } : {}),
    };
  }
  if (operacao === "funil.criar") return { funil: [doFunil(conteudo)] };
  if (operacao === "funil.etapas") return { etapa: lista(conteudo.criar).map(daEtapa) };
  if (operacao === "agenda.tipo") return { tipo_de_agendamento: [Object.keys(objeto(conteudo.criar))] };
  if (operacao === "retorno.fluxo") return { fluxo_de_retorno: [doRetorno(conteudo)] };
  if (operacao === "agente.criar") return { agente: [Object.keys(conteudo)] };
  return {};
}

/**
 * Os campos que alguém pediu em cada item. O padrão do sistema a tela recolhe, e valor igual ao padrão
 * também pode ter sido pedido: só o conteúdo gravado sabe a diferença. Item que muda algo que já existe
 * só traz o que foi pedido, e por isso não entra aqui.
 */
export function camposPedidos(p: {
  operacao: string;
  conteudo: unknown;
  itens: ReadonlyArray<{ alvo_tipo: string; acao: string }>;
}): string[][] {
  const conteudo = objeto(p.conteudo);
  // No lote, o mesmo pedido vale para todos os negócios.
  if (p.operacao === "negocios.mover" || p.operacao === "negocios.tarefa") return p.itens.map(() => Object.keys(conteudo));
  const filas = porTipo(p.operacao, conteudo);
  return p.itens.map((i) => (i.acao === "criar" && filas[i.alvo_tipo]?.shift()) || []);
}
