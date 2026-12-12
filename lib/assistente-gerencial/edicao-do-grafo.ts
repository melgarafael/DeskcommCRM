/** Editor conversacional: operações mínimas, validadas, sobre o RASCUNHO EM MEMÓRIA.
 * Não escreve no banco nem publica. Nunca executa o código produzido pela IA.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  NODE_TYPES,
  flowGraphSchema,
  flowNodeSchema,
  flowEdgeSchema,
  type FlowGraph,
  type FlowNode,
} from "@/lib/followup/graph-schema";
import { NOS_DA_SUPERFICIE } from "@/lib/followup/validate-publish";

const identificador = z.string().trim().min(1).max(120);
const textoCurto = z.string().trim().min(1).max(60);
const jsonCurto = z.string().max(4500);

export const operacaoSchema = z.discriminatedUnion("tipo", [
  z.strictObject({
    tipo: z.literal("adicionar_no"),
    ref: identificador,
    classe: z.enum(NODE_TYPES),
    titulo: textoCurto,
    config_json: jsonCurto,
    depois_de: identificador.optional(),
  }),
  z.strictObject({
    tipo: z.literal("editar_no"),
    id: identificador,
    titulo: textoCurto.optional(),
    config_json: jsonCurto.optional(),
  }),
  z.strictObject({ tipo: z.literal("remover_no"), id: identificador }),
  z.strictObject({
    tipo: z.literal("conectar"),
    origem: identificador,
    destino: identificador,
    condicao_json: z.string().max(500).optional(),
  }),
  z.strictObject({ tipo: z.literal("remover_conexao"), id: identificador }),
]);
export const edicaoSchema = z.strictObject({
  explicacao: z.string().trim().min(1).max(600),
  operacoes: z.array(operacaoSchema).min(1).max(12),
});
export type EdicaoSolicitada = z.infer<typeof edicaoSchema>;

function lerObjetoJSON(valor: string): Record<string, unknown> {
  let json: unknown;
  try {
    json = JSON.parse(valor);
  } catch {
    throw new Error("A IA enviou uma configuração JSON inválida.");
  }
  if (!json || Array.isArray(json) || typeof json !== "object")
    throw new Error("A configuração do nó deve ser um objeto JSON.");
  return json as Record<string, unknown>;
}

function resolver(ref: string, aliases: Map<string, string>): string {
  return aliases.get(ref) ?? ref;
}

/** Recebe o grafo capturado na requisição; nenhuma mutação acontece até TODAS as operações passarem. */
export function aplicarEdicaoAoRascunho(
  atual: FlowGraph,
  entrada: EdicaoSolicitada,
): { graph: FlowGraph; descricao: string } {
  const edicao = edicaoSchema.parse(entrada);
  const nodes: FlowNode[] = atual.nodes.map((n) => structuredClone(n));
  const edges = atual.edges.map((e) => structuredClone(e));
  const aliases = new Map<string, string>();
  const permitidos = new Set<string>(NOS_DA_SUPERFICIE.followup);
  const tipos = new Set<string>(NODE_TYPES);
  for (const operacao of edicao.operacoes) {
    if (operacao.tipo === "adicionar_no") {
      if (!tipos.has(operacao.classe) || !permitidos.has(operacao.classe))
        throw new Error(`O nó ${operacao.classe} não está disponível no editor de follow-up.`);
      if (aliases.has(operacao.ref) || nodes.some((n) => n.id === operacao.ref))
        throw new Error("Referência de nó duplicada.");
      const anterior = operacao.depois_de
        ? nodes.find((n) => n.id === resolver(operacao.depois_de!, aliases))
        : null;
      if (operacao.depois_de && !anterior)
        throw new Error("Não encontrei o nó de referência para inserir o novo passo.");
      const id = `assistente-${randomUUID()}`;
      const posicao = anterior
        ? { x: anterior.position.x + 240, y: anterior.position.y }
        : { x: 100 + (nodes.length % 3) * 240, y: 100 + Math.floor(nodes.length / 3) * 160 };
      while (
        nodes.some(
          (no) =>
            Math.abs(no.position.x - posicao.x) < 230 && Math.abs(no.position.y - posicao.y) < 110,
        )
      ) {
        posicao.y += 150;
      }
      const validado = flowNodeSchema.safeParse({
        id,
        type: operacao.classe,
        label: operacao.titulo,
        position: posicao,
        config: lerObjetoJSON(operacao.config_json),
      });
      if (!validado.success)
        throw new Error(`A configuração de ${operacao.titulo} não é aceita pelo editor.`);
      nodes.push(validado.data);
      aliases.set(operacao.ref, id);
      continue;
    }
    if (operacao.tipo === "editar_no") {
      const id = resolver(operacao.id, aliases);
      const indice = nodes.findIndex((n) => n.id === id);
      if (indice === -1) throw new Error(`Nó não encontrado: ${operacao.id}`);
      if (!operacao.titulo && !operacao.config_json)
        throw new Error("Nenhuma alteração foi solicitada para o nó.");
      const anterior = nodes[indice];
      if (!anterior) throw new Error(`Nó não encontrado: ${operacao.id}`);
      const patch = operacao.config_json ? lerObjetoJSON(operacao.config_json) : {};
      // Cada modo de espera tem um schema estrito com campos próprios.
      const trocaModo =
        anterior.type === "wait" && "mode" in patch && patch.mode !== anterior.config.mode;
      const cfg = trocaModo ? patch : { ...anterior.config, ...patch };
      const validado = flowNodeSchema.safeParse({
        ...anterior,
        label: operacao.titulo ?? anterior.label,
        config: cfg,
      });
      if (!validado.success) throw new Error(`A alteração do nó ${anterior.label} não é válida.`);
      nodes[indice] = validado.data;
      continue;
    }
    if (operacao.tipo === "remover_no") {
      const id = resolver(operacao.id, aliases);
      const indice = nodes.findIndex((n) => n.id === id);
      if (indice === -1) throw new Error(`Nó não encontrado: ${operacao.id}`);
      const anterior = nodes[indice];
      if (!anterior) throw new Error(`Nó não encontrado: ${operacao.id}`);
      // O início é propriedade do fluxo; removê-lo acidentalmente deixa a automação sem entrada.
      if (anterior.type === "trigger") throw new Error("A IA não pode remover o gatilho inicial.");
      nodes.splice(indice, 1);
      for (let i = edges.length - 1; i >= 0; i--) {
        const edge = edges[i];
        if (edge && (edge.source === id || edge.target === id)) edges.splice(i, 1);
      }
      continue;
    }
    if (operacao.tipo === "conectar") {
      const source = resolver(operacao.origem, aliases);
      const target = resolver(operacao.destino, aliases);
      if (
        source === target ||
        !nodes.some((n) => n.id === source) ||
        !nodes.some((n) => n.id === target)
      )
        throw new Error("Origem ou destino inválido para esta conexão.");
      if (edges.some((e) => e.source === source && e.target === target))
        throw new Error("Esta conexão já existe.");
      let condition: unknown = { type: "always" };
      if (operacao.condicao_json) {
        try {
          condition = JSON.parse(operacao.condicao_json);
        } catch {
          throw new Error("Condição da conexão inválida.");
        }
      }
      const parsed = flowEdgeSchema.safeParse({
        id: `assistente-edge-${randomUUID()}`,
        source,
        target,
        priority: 0,
        condition,
      });
      if (!parsed.success) throw new Error("Condição de conexão não suportada pelo editor.");
      edges.push(parsed.data);
      continue;
    }
    const indice = edges.findIndex((e) => e.id === operacao.id);
    if (indice === -1) throw new Error(`Conexão não encontrada: ${operacao.id}`);
    edges.splice(indice, 1);
  }
  if (nodes.length > 60 || edges.length > 120)
    throw new Error("O fluxo ultrapassou os limites do editor.");
  // O schema nativo exige ao menos 2 nós. Rascunhos ainda vazios são aceitos no canvas,
  // mas cada nó e aresta também passa no schema individual antes de entrar aqui.
  if (nodes.length >= 2) {
    const valido = flowGraphSchema.safeParse({
      nodes,
      edges,
      ...(atual.settings ? { settings: atual.settings } : {}),
    });
    if (!valido.success)
      throw new Error("As operações deixaram o rascunho estruturalmente inválido.");
    return { graph: valido.data, descricao: edicao.explicacao };
  }
  if (edges.length) throw new Error("Não pode haver conexões sem os nós necessários.");
  return {
    graph: { nodes, edges, ...(atual.settings ? { settings: atual.settings } : {}) },
    descricao: edicao.explicacao,
  };
}
