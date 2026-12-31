import { createHash } from "node:crypto";

import type { FornecedorDaChave } from "./contas";
import type { Pedido } from "./executor-repasse-regras";

/**
 * Quanto a entrada de uma chamada pode contar, sempre para mais. As mesmas regras de
 * `docker/contribuidor/gasto.py`.
 */

/** O fornecedor soma instruções próprias quando há ferramentas. */
export const ENTRADA_FIXA = 1000;
/** Mais que a maior imagem que os dois aceitam. */
const TOKENS_DA_IMAGEM = 12_000;

/** Quantos tokens o fornecedor contou em cada pedido, pelo resumo das opções e da conversa dele, em ordem. */
type Contagens = Map<string, number>;
/** ponytail: na memória, como as filas do repasse; sem ela, a conta volta ao máximo. Guarda as execuções mais recentes. */
export const contagens = new Map<string, Contagens>();
const EXECUCOES_GUARDADAS = 200;

export function guardarContagem(execucaoId: string, ate: string, contados: number | null): void {
  if (!contados) return;
  const dela = contagens.get(execucaoId) ?? new Map<string, number>();
  contagens.delete(execucaoId);
  contagens.set(execucaoId, dela.set(ate, Math.max(contados, dela.get(ate) ?? 0)));
  if (contagens.size > EXECUCOES_GUARDADAS) contagens.delete(contagens.keys().next().value!);
}

const objeto = (v: unknown): v is Pedido => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A lista em partes, na ordem: cada item e cada bloco dele. O marcador de cache muda de lugar sozinho e não conta, e o mesmo
 * texto vem ora solto, ora num bloco: aqui os dois são iguais.
 */
function* partes(itens: unknown): Generator<unknown> {
  for (const item of Array.isArray(itens) ? itens : [itens]) {
    let blocos: unknown[] = [item];
    if (objeto(item) && (typeof item.content === "string" || Array.isArray(item.content))) {
      blocos = [{ ...item, content: null }, ...(typeof item.content === "string" ? [{ type: "text", text: item.content }] : item.content)];
    }
    for (const b of blocos) {
      if (objeto(b)) {
        const { cache_control: _marcador, ...resto } = b;
        yield resto;
      } else yield b;
    }
  }
}

/** Se a parte pode mudar o custo do que veio antes dela: ferramenta retirada, ou mensagem da Anthropic que traz opção junto. */
const mudaOAnterior = (p: unknown, fornecedor: FornecedorDaChave) =>
  objeto(p) &&
  (p.type === "tool_removal" || (fornecedor === "anthropic" && "role" in p && Object.keys(p).some((c) => c !== "role" && c !== "content")));

const RESULTADOS = new Set<unknown>(["tool_result", "function_call_output", "custom_tool_call_output"]);

/** O bloco sem os bytes das imagens, e quantas eram. Só onde o fornecedor as lê como imagem: noutro lugar, é texto. */
function semImagem(bloco: unknown): [unknown, number] {
  if (!objeto(bloco)) return [bloco, 0];
  for (const campo of ["content", "output"]) {
    const dentro = bloco[campo];
    if (!RESULTADOS.has(bloco.type) || !Array.isArray(dentro)) continue;
    const lidos = dentro.map(semImagem);
    return [{ ...bloco, [campo]: lidos.map(([b]) => b) }, lidos.reduce((soma, [, imagens]) => soma + imagens, 0)];
  }
  if (bloco.type === "image" && objeto(bloco.source) && bloco.source.type === "base64") return [{ ...bloco, source: { ...bloco.source, data: "" } }, 1];
  if (bloco.type === "input_image" && typeof bloco.image_url === "string" && bloco.image_url.startsWith("data:image/")) return [{ ...bloco, image_url: "" }, 1];
  return [bloco, 0];
}

/** O máximo que a parte pode virar. Um token tem ao menos um byte, e texto denso chega perto disso. */
function maximo(parte: unknown): number {
  const [texto, imagens] = semImagem(parte);
  return Buffer.byteLength(JSON.stringify(texto) ?? "") + imagens * TOKENS_DA_IMAGEM;
}

/**
 * O que o fornecedor já contou vale pelo que ele disse, e só o que veio depois vai pelo máximo. Serve a contagem mais longa que
 * seja o começo exato deste pedido, com as mesmas opções; se algo saiu ou mudou, conta tudo de novo. `ate`: onde guardar a
 * contagem deste pedido.
 */
export function estimarEntrada(fornecedor: FornecedorDaChave, pedido: Pedido, ja: Contagens = new Map()): { tokens: number; ate: string } {
  // client_metadata é só a identificação que o Codex manda, e muda no meio da sessão: não vai ao modelo nem é cobrado.
  const { messages, input, client_metadata: _identificacao, ...opcoes } = pedido;
  const ferramentas = Array.isArray(opcoes.tools) ? opcoes.tools.filter(objeto) : [];
  const resumir = (anterior: string, x: unknown) => createHash("sha256").update(anterior).update(JSON.stringify(x) ?? "").digest("hex");
  let ate = resumir("", opcoes);
  let inteiro = ENTRADA_FIXA + maximo(opcoes);
  let desde = ja.get(ate);
  for (const p of [messages, input].filter((x) => x !== undefined).flatMap((x) => [...partes(x)])) {
    ate = resumir(ate, p);
    let custa = maximo(p);
    // A definição da ferramenta oferecida no meio da conversa só entra na conta agora.
    if (objeto(p) && p.type === "tool_addition") custa += maximo(ferramentas.find((f) => f.name === (p.tool as Pedido | undefined)?.name));
    inteiro += custa;
    desde = ja.get(ate) ?? (desde === undefined || mudaOAnterior(p, fornecedor) ? undefined : desde + custa);
  }
  return { tokens: Math.min(inteiro, desde ?? inteiro), ate };
}
