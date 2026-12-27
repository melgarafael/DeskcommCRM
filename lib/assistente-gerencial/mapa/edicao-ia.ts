/** Contrato de edição VISUAL: jamais executa automações nem persiste dados do CRM. */
import { randomId } from "@/lib/random-id";
import { textoDoAssistente } from "../textos";
import { z } from "zod";
import { mapaParaIaSchema, projetarMapa, reconstruirMapa, type MapaParaIa } from "./projecao";
import {
  conectarTopicos,
  editarTopico,
  novoTopico,
  organizarMapa,
  removerTopico,
} from "./operacoes";
import { blocoDisponivelSchema } from "../studio/blocos";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const texto = z.string().trim().min(1).max(140);
const tom = z.enum(["neutro", "destaque", "suave", "informacao"]);
const forma = z.enum(["cartao", "arredondado", "capsula"]);
const tamanho = z.enum(["normal", "grande"]);
const posicao = z.number().finite().min(-15000).max(15000);
const ref = z.string().regex(/^novo_[a-zA-Z0-9_-]{1,30}$/);
const criar = z.strictObject({
  tipo: z.literal("criar"),
  ref,
  pai: id.optional(),
  label: texto,
  nota: z.string().max(800).optional(),
  tom: tom.optional(),
  forma: forma.optional(),
  tamanho: tamanho.optional(),
  bloco: blocoDisponivelSchema.optional(),
});
const editar = z.strictObject({
  tipo: z.literal("editar"),
  id,
  label: texto.optional(),
  nota: z.string().max(800).optional(),
  tom: tom.optional(),
  forma: forma.optional(),
  tamanho: tamanho.optional(),
  bloco: blocoDisponivelSchema.optional(),
});
const conectar = z.strictObject({ tipo: z.literal("conectar"), origem: id, destino: id });
const mover = z.strictObject({ tipo: z.literal("mover"), id, x: posicao, y: posicao });
const excluir = z.strictObject({ tipo: z.literal("excluir"), id });
const organizar = z.strictObject({ tipo: z.literal("organizar") });
export const planoMapaSchema = z.strictObject({
  operacoes: z
    .array(z.discriminatedUnion("tipo", [criar, editar, conectar, mover, excluir, organizar]))
    .min(1)
    .max(18),
});
export type PlanoMapa = z.infer<typeof planoMapaSchema>;

/** Toda a proposta é validada em uma cópia; erro em qualquer passo recusa o lote inteiro. */
export function executarPlanoMapa(
  entrada: MapaParaIa,
  plano: PlanoMapa,
  idioma = "pt-BR",
): { grafo: MapaParaIa; descricao: string } {
  let grafo = reconstruirMapa(mapaParaIaSchema.parse(entrada));
  const referencias = new Map<string, string>();
  const tipos: string[] = [];
  const resolver = (chave: string) => referencias.get(chave) ?? chave;
  const existe = (chave: string) => grafo.nodes.some((n) => n.id === resolver(chave));
  const exigir = (chave: string) => {
    if (!existe(chave)) throw new Error("A edição menciona um tópico inexistente.");
    return resolver(chave);
  };
  for (const operacao of planoMapaSchema.parse(plano).operacoes) {
    if (operacao.tipo === "criar") {
      if (referencias.has(operacao.ref) || existe(operacao.ref))
        throw new Error("Referência temporária duplicada.");
      if (grafo.nodes.length >= 60) throw new Error("Limite de 60 tópicos atingido.");
      const pai = operacao.pai ? exigir(operacao.pai) : undefined;
      if (pai && grafo.edges.length >= 120) throw new Error("Limite de 120 conexões atingido.");
      const novoId = `topico-${randomId()}`;
      grafo = novoTopico(grafo, novoId, pai);
      grafo = editarTopico(grafo, novoId, {
        label: operacao.label,
        ...(operacao.nota !== undefined && { nota: operacao.nota }),
        ...(operacao.tom && { tom: operacao.tom }),
        ...(operacao.forma && { forma: operacao.forma }),
        ...(operacao.tamanho && { tamanho: operacao.tamanho }),
        ...(operacao.bloco && { bloco: operacao.bloco }),
      });
      referencias.set(operacao.ref, novoId);
      tipos.push("criação");
    } else if (operacao.tipo === "editar") {
      const alvo = exigir(operacao.id);
      const { tipo: _tipo, id: _id, ...campos } = operacao;
      if (!Object.keys(campos).length) throw new Error("Edição sem campos.");
      grafo = editarTopico(grafo, alvo, campos);
      tipos.push("edição");
    } else if (operacao.tipo === "conectar") {
      const origem = exigir(operacao.origem);
      const destino = exigir(operacao.destino);
      if (origem === destino || grafo.edges.length >= 120)
        throw new Error("Conexão inválida ou limite de conexões atingido.");
      grafo = conectarTopicos(grafo, origem, destino);
      tipos.push("conexão");
    } else if (operacao.tipo === "mover") {
      const alvo = exigir(operacao.id);
      grafo = {
        ...grafo,
        nodes: grafo.nodes.map((no) =>
          no.id === alvo ? { ...no, position: { x: operacao.x, y: operacao.y } } : no,
        ),
      };
      tipos.push("reposicionamento");
    } else if (operacao.tipo === "excluir") {
      grafo = removerTopico(grafo, exigir(operacao.id));
      tipos.push("exclusão");
    } else if (operacao.tipo === "organizar") {
      grafo = organizarMapa(grafo);
      tipos.push("organização");
    }
  }
  const resultado = projetarMapa(grafo);
  mapaParaIaSchema.parse(resultado);
  if (JSON.stringify(resultado) === JSON.stringify(entrada))
    throw new Error("A proposta não alterou o mapa.");
  return {
    grafo: resultado,
    descricao: textoDoAssistente("{quantidade} operação(ões): {tipos}.", idioma, {
      quantidade: plano.operacoes.length,
      tipos: [...new Set(tipos)].map((tipo) => textoDoAssistente(tipo, idioma)).join(", "),
    }),
  };
}
