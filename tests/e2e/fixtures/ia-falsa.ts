/**
 * Um fornecedor de IA de mentira e um servidor do app que fala com ele.
 *
 * O servidor da suíte nasce com `INTERNAL_AGENT_RUN_STUB=true`, e o teste lado a lado recusa resposta de
 * mentira. Este é outro processo do MESMO build, sem esse interruptor e com `OPENROUTER_BASE_URL` (a
 * variável que a instalação já usa para apontar um gateway próprio) neste endereço local. Motor, gates,
 * limite de gasto e comparação rodam de verdade; só o texto que o modelo devolveria é roteirizado.
 */
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import pg from "pg";

import { seedPlatformPlaybook } from "@/lib/agent-engine/agent/playbook-seed";
import { bufToBytea, encryptKey } from "@/lib/crypto/aes_gcm";
import { credenciaisSupabaseDeTeste } from "@/scripts/lib/env-de-teste";

import type { FornecedorDeIa } from "../helpers/trabalhadores";

interface Mensagem {
  role: string;
  content?: unknown;
}

export interface RoteiroDaIa {
  /** Recebe a conversa inteira que o motor mandou, instruções junto, e devolve o que o agente diria. */
  responder(conversa: string): string;
  /** Entre duas respostas, a comparação prefere a que está aqui. As duas ou nenhuma: empate. */
  boas: string[];
}

/** Para `publicarAgente`: a chave é inventada, mas o motor consegue abri-la, e o modelo tem preço, que o teste exige. */
export function fornecedorDeMentira(): FornecedorDeIa {
  const chave = encryptKey("chave-ficticia-0000");
  return {
    provider: "openrouter",
    model: "anthropic/claude-sonnet-5",
    chave: {
      api_key_encrypted: bufToBytea(chave.ciphertext),
      api_key_iv: bufToBytea(chave.iv),
      api_key_tag: bufToBytea(chave.tag),
      api_key_last4: chave.last4,
    },
  };
}

/** O texto de base do agente, que numa instalação o worker grava ao subir. A suíte não sobe o worker. */
export async function gravarTextoDeBase(): Promise<void> {
  const pool = new pg.Pool({ connectionString: credenciaisSupabaseDeTeste().dbUrl, max: 1 });
  try {
    await seedPlatformPlaybook(pool);
  } finally {
    await pool.end();
  }
}

const abrir = (servidor: Server) =>
  new Promise<number>((pronto, falhou) => {
    servidor.once("error", falhou);
    servidor.listen(0, "127.0.0.1", () => pronto((servidor.address() as AddressInfo).port));
  });
const fechar = (servidor: Server) => new Promise<void>((pronto) => servidor.close(() => pronto()));

async function ler(req: IncomingMessage): Promise<string> {
  let corpo = "";
  for await (const parte of req) corpo += String(parte);
  return corpo;
}

function pensar(roteiro: RoteiroDaIa, pedido: { messages: Mensagem[]; tools?: unknown[] }) {
  const conversa = JSON.stringify(pedido.messages);
  if (conversa.includes("MESMA pergunta de um cliente")) {
    const texto = pedido.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
    const [a, b] = ["resposta_a", "resposta_b"].map((lado) => {
      const resto = texto.slice(texto.indexOf(lado) + lado.length);
      return roteiro.boas.some((boa) => resto.split("resposta_b")[0]!.includes(boa));
    });
    return { content: JSON.stringify(a === b ? { melhor: "igual", motivo: "equivalente" } : { melhor: a ? "a" : "b", motivo: "mais_correta" }) };
  }
  if (!pedido.tools?.length) {
    // O fechamento do turno, que o motor pede em JSON.
    return { content: JSON.stringify({ commitments: [], objections: [], next_action: null, rolling_summary: "Teste.", declaracao: { promessas: [] } }) };
  }
  if (pedido.messages.at(-1)?.role === "tool") return { content: "Pronto." };
  return {
    content: null,
    tool_calls: [
      { id: "chamada_1", type: "function", function: { name: "send_message", arguments: JSON.stringify({ body: roteiro.responder(conversa) }) } },
    ],
  };
}

export async function abrirIaFalsa(roteiro: RoteiroDaIa) {
  let chamadas = 0;
  const fornecedor = createServer(async (req, res) => {
    const pedido = JSON.parse((await ler(req)) || "{}");
    if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    chamadas += 1;
    const message = { role: "assistant", ...pensar(roteiro, pedido) };
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: `resposta_${chamadas}`,
        object: "chat.completion",
        created: 0,
        model: pedido.model,
        choices: [{ index: 0, message, finish_reason: "tool_calls" in message ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      }),
    );
  });
  const portaDaIa = await abrir(fornecedor);
  const vaga = createServer();
  const porta = await abrir(vaga);
  await fechar(vaga);

  const app = spawn("node_modules/.bin/next", ["start", "--port", String(porta)], {
    env: { ...process.env, INTERNAL_AGENT_RUN_STUB: "false", OPENROUTER_BASE_URL: `http://127.0.0.1:${portaDaIa}/api/v1` },
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
  });
  const encerrar = async () => {
    if (app.pid && app.exitCode === null) {
      const saiu = new Promise((pronto) => app.once("exit", pronto));
      process.kill(-app.pid, "SIGKILL");
      await saiu;
    }
    fornecedor.closeAllConnections();
    await fechar(fornecedor);
  };
  const url = `http://localhost:${porta}`;
  for (let volta = 0; ; volta++) {
    if (await fetch(`${url}/login`).then((r) => r.ok, () => false)) break;
    if (volta >= 60 || app.exitCode !== null) {
      await encerrar();
      throw new Error("O servidor que fala com a IA de mentira não subiu.");
    }
    await new Promise((pronto) => setTimeout(pronto, 1_000));
  }
  return { url, chamadas: () => chamadas, encerrar };
}
