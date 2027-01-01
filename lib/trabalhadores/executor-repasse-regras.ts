/**
 * O que um pedido de modelo pode levar ao fornecedor. As mesmas regras do porteiro do contêiner
 * (`docker/trabalhadores/porteiro.py`), conferidas de novo aqui: na dúvida, recusa.
 */
export const LIMITE_DO_CORPO = 8 * 1024 * 1024;
const LIMITE_DE_FERRAMENTAS = 500;
const LIMITE_DE_PROFUNDIDADE = 4;

const TIPOS_DA_OPENAI = new Set(["function", "custom", "namespace"]);
const TIPOS_DA_ANTHROPIC = new Set(["custom", "function"]);
const CAMPOS_DE_ENDERECO = ["image_url", "file_url", "audio_url", "video_url", "server_url"];
/** A mesma lista do porteiro; um teste compara as duas. */
export const BETAS: ReadonlySet<string> = new Set([
  "claude-code-20250219",
  "interleaved-thinking-2025-05-14",
  "context-management-2025-06-27",
  "per-turn-control-2026-07-01",
  "mid-conversation-tool-changes-2026-07-01",
  "thinking-token-count-2026-05-13",
  "effort-2025-11-24",
  "thinking-display-updates-2026-08-18",
  "token-counting-2024-11-01",
]);

export class PedidoRecusado extends Error {
  constructor(
    readonly status: 400 | 403 | 413 | 415,
    message: string,
  ) {
    super(message);
    this.name = "PedidoRecusado";
  }
}

export type Pedido = Record<string, unknown>;
const ehObjeto = (v: unknown): v is Pedido => typeof v === "object" && v !== null && !Array.isArray(v);

/** Chave repetida: um leitor fica com a primeira e outro com a última. O texto já é JSON válido. */
function temChaveRepetida(json: string): boolean {
  const pilha: Array<Set<string> | null> = [];
  let ultimoTexto = "";
  for (let i = 0; i < json.length; i += 1) {
    const c = json[i];
    if (c === '"') {
      let fim = i + 1;
      while (json[fim] !== '"') fim += json[fim] === "\\" ? 2 : 1;
      ultimoTexto = json.slice(i, fim + 1);
      i = fim;
    } else if (c === "{") pilha.push(new Set());
    else if (c === "[") pilha.push(null);
    else if (c === "}" || c === "]") pilha.pop();
    else if (c === ":") {
      const chaves = pilha[pilha.length - 1]!;
      const chave = JSON.parse(ultimoTexto) as string;
      if (chaves.has(chave)) return true;
      chaves.add(chave);
    }
  }
  return false;
}

export function lerPedido(texto: string): Pedido {
  let pedido: unknown;
  try {
    pedido = JSON.parse(texto);
  } catch {
    throw new PedidoRecusado(400, "corpo não é um pedido JSON legível");
  }
  if (!ehObjeto(pedido) || temChaveRepetida(texto)) throw new PedidoRecusado(400, "corpo não é um pedido JSON legível");
  return pedido;
}

function* percorrer(raiz: unknown): Generator<Pedido> {
  const pilha: unknown[] = [raiz];
  while (pilha.length > 0) {
    const x = pilha.pop();
    if (Array.isArray(x)) for (const v of x) pilha.push(v);
    else if (ehObjeto(x)) {
      yield x;
      for (const v of Object.values(x)) pilha.push(v);
    }
  }
}

type Como = "texto" | "cheio" | "imagem" | "objeto" | "lista" | "blocos" | "resultado" | "ferramenta";
type Tipos = Readonly<Record<string, Readonly<Record<string, Como>>>>;
/**
 * O que pode ir na conversa, e o campo em que o conteúdo vem junto. Lista fechada: o que só cita algo guardado no fornecedor
 * não passou por aqui, pode ser de outra conversa, e é cobrado inteiro. A mesma do porteiro; as duas passam pelos casos de
 * tests/fixtures/trabalhadores-conteudo-do-modelo.json. "texto" pode ser vazio, "cheio" não.
 */
const ITENS_DA_OPENAI: Tipos = {
  message: { content: "blocos" },
  reasoning: { encrypted_content: "cheio" },
  function_call: { name: "cheio", arguments: "texto" },
  function_call_output: { output: "blocos" },
  custom_tool_call: { name: "cheio", input: "texto" },
  custom_tool_call_output: { output: "blocos" },
  additional_tools: { tools: "lista" },
};
const BLOCOS_DA_OPENAI: Tipos = {
  input_text: { text: "texto" },
  output_text: { text: "texto" },
  refusal: { refusal: "texto" },
  input_image: { image_url: "imagem" },
};
const BLOCOS_DO_RESULTADO: Tipos = { text: { text: "texto" }, image: { source: "imagem" } };
const BLOCOS_DA_ANTHROPIC: Tipos = {
  ...BLOCOS_DO_RESULTADO,
  thinking: { thinking: "texto", signature: "cheio" },
  redacted_thinking: { data: "cheio" },
  tool_use: { name: "cheio", input: "objeto" },
  tool_result: { content: "resultado" },
  tool_addition: { tool: "ferramenta" },
  tool_removal: { tool: "ferramenta" },
};

/** Se é um item da conversa, ou um bloco, de um tipo da lista e com o próprio conteúdo. */
function embutido(x: unknown, tipos: Tipos, dentro: Tipos = {}): boolean {
  if (!ehObjeto(x) || (x.file_id ?? null) !== null) return false;
  const tipo = "type" in x ? x.type : "message";
  if (typeof tipo !== "string" || !Object.hasOwn(tipos, tipo)) return false;
  return Object.entries(tipos[tipo]!).every(([campo, como]) => vemJunto(x[campo], como, dentro));
}

function vemJunto(v: unknown, como: Como, dentro: Tipos): boolean {
  switch (como) {
    case "texto":
      return typeof v === "string";
    case "cheio":
      return typeof v === "string" && v !== "";
    case "imagem": // a da OpenAI é um endereço `data:`
      return ehObjeto(v) ? v.type === "base64" && typeof v.data === "string" : typeof v === "string" && v.startsWith("data:");
    case "objeto":
      return ehObjeto(v);
    case "lista":
      return Array.isArray(v);
    case "ferramenta": // o Claude Code oferece assim a que chegou atrasada; ela tem de estar em `tools` deste pedido
      return ehObjeto(v) && v.type === "tool_reference" && typeof v.name === "string";
    case "resultado": // uma ferramenta pode não ter devolvido nada
      return v === undefined || v === null || vemJunto(v, "blocos", BLOCOS_DO_RESULTADO);
    case "blocos":
      return typeof v === "string" || (Array.isArray(v) && v.every((b) => embutido(b, dentro)));
  }
}
const NAO_VEIO_JUNTO = "conteúdo que não veio no pedido";

/** Também tira do pedido o que faria o fornecedor encurtar a conversa: ela custaria menos agora e voltaria inteira depois. */
export function conferirAnthropic(pedido: Pedido): void {
  const ferramentas = pedido.tools ?? [];
  if (!Array.isArray(ferramentas) || !ferramentas.every(ehObjeto)) throw new PedidoRecusado(400, "tools não é uma lista de ferramentas");
  if (ferramentas.length > LIMITE_DE_FERRAMENTAS) throw new PedidoRecusado(400, "ferramentas demais");
  if ("mcp_servers" in pedido || "container" in pedido) throw new PedidoRecusado(403, "recurso que roda no fornecedor");
  for (const x of percorrer(pedido)) {
    if (ehObjeto(x.source) && (x.source.type === "url" || x.source.type === "file")) {
      throw new PedidoRecusado(403, "endereço para o fornecedor buscar: source");
    }
    // Ferramenta também pode ser oferecida no meio da conversa.
    if (Array.isArray(x.tools) && !x.tools.every((f) => ehObjeto(f) && TIPOS_DA_ANTHROPIC.has(("type" in f ? f.type : "custom") as string))) {
      throw new PedidoRecusado(403, "ferramenta que roda no fornecedor");
    }
  }
  const { system = "", messages = [] } = pedido;
  const conversa = Array.isArray(messages) && messages.every((m) => ehObjeto(m) && vemJunto(m.content, "blocos", BLOCOS_DA_ANTHROPIC));
  if (!conversa || !vemJunto(system, "blocos", { text: { text: "texto" } })) throw new PedidoRecusado(403, NAO_VEIO_JUNTO);
  const declaradas = new Set(ferramentas.map((f) => f.name));
  const oferecidas = (messages as Pedido[]).flatMap((m) => (Array.isArray(m.content) ? (m.content as Pedido[]) : []))
    .filter((b) => b.type === "tool_addition" || b.type === "tool_removal");
  if (!oferecidas.every((b) => declaradas.has((b.tool as Pedido).name))) throw new PedidoRecusado(403, NAO_VEIO_JUNTO);
  delete pedido.context_management;
}

function contarDaOpenAi(itens: unknown, conta: { total: number }, nivel = 1): void {
  if (itens === undefined || itens === null) return;
  if (!Array.isArray(itens)) throw new PedidoRecusado(400, "tools não é uma lista");
  conta.total += itens.length;
  if (nivel > LIMITE_DE_PROFUNDIDADE || conta.total > LIMITE_DE_FERRAMENTAS) throw new PedidoRecusado(400, "ferramentas demais");
  for (const f of itens) {
    if (!ehObjeto(f) || !TIPOS_DA_OPENAI.has(f.type as string)) throw new PedidoRecusado(403, "ferramenta que roda no fornecedor");
    contarDaOpenAi(f.tools, conta, nivel + 1);
  }
}

/** Também marca o pedido para o fornecedor não o guardar. */
export function conferirOpenAi(pedido: Pedido): void {
  const conta = { total: 0 };
  contarDaOpenAi(pedido.tools, conta);
  // A conversa guardada lá entra na conta sem passar por aqui.
  for (const campo of ["prompt", "previous_response_id", "conversation"]) {
    if (pedido[campo] !== undefined && pedido[campo] !== null) throw new PedidoRecusado(403, "pedido guardado no fornecedor");
  }
  const conferirEndereco = (x: Pedido) => {
    for (const campo of CAMPOS_DE_ENDERECO) {
      const valor = ehObjeto(x[campo]) ? x[campo].url : x[campo];
      if (typeof valor === "string" && !valor.startsWith("data:")) {
        throw new PedidoRecusado(403, `endereço para o fornecedor buscar: ${campo}`);
      }
    }
  };
  for (const x of percorrer(pedido.input)) {
    // O programa oferece o `exec` mesmo desligado; quem o chamou não segue.
    if (x.type === "custom_tool_call" && x.name === "exec") throw new PedidoRecusado(403, "o modelo tentou executar código");
    if ("tools" in x) contarDaOpenAi(x.tools, conta);
    conferirEndereco(x);
  }
  for (const x of percorrer(pedido.tools)) {
    // Dentro da descrição de uma ferramenta, um `tools` que não é lista é nome de parâmetro.
    if (Array.isArray(x.tools)) contarDaOpenAi(x.tools, { total: 0 });
    conferirEndereco(x);
  }
  const escolha = pedido.tool_choice;
  if (ehObjeto(escolha)) contarDaOpenAi(escolha.type === "allowed_tools" ? escolha.tools : [escolha], { total: 0 });
  const entrada = pedido.input ?? "";
  if (typeof entrada !== "string" && !(Array.isArray(entrada) && entrada.every((i) => embutido(i, ITENS_DA_OPENAI, BLOCOS_DA_OPENAI)))) {
    throw new PedidoRecusado(403, NAO_VEIO_JUNTO);
  }
  const encurta = pedido.context_management ?? [];
  if ((pedido.truncation ?? "disabled") !== "disabled" || !Array.isArray(encurta) || encurta.length > 0) {
    throw new PedidoRecusado(403, "conversa encurtada pelo fornecedor");
  }
  pedido.store = false;
}
