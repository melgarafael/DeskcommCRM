// @vitest-environment node
/**
 * #4937 — O RELAY DO PAREAMENTO NÃO PODE ENGOLIR O FIM SEM CÓDIGO.
 *
 * Quando o WhatsApp recusa a versão do cliente embutido no serviço de voz, o
 * whatsmeow encerra o canal de QR e o serviço emite
 * `auth-state {state:"logged_out", paired:false}` sem NUNCA ter mandado um
 * código. O relay (`app/api/v1/voice/events/route.ts`) só tratava esse estado
 * quando havia um QR na tela (`sessaoDoQrNaTela`): sem QR, o evento caía no
 * vazio, a stream ficava aberta e a tela girava "Preparando o código…" para
 * sempre. É a metade silenciosa do defeito — a imagem já corrigida resolve o
 * pareamento de quem instala hoje, mas quem ficar com o serviço antigo (ou com
 * outra falha de pareamento) continua sem saber por quê.
 *
 * O que este arquivo prova, contra o handler REAL (auth e Supabase mockados, o
 * upstream é um stream nosso):
 *
 *  1. sem código e sem texto de erro → `failed` com motivo `sem_codigo`, e a
 *     stream FECHA (a tela para de girar);
 *  2. com o texto da recusa → o motivo é `client_outdated` (o caso do 405);
 *  3. QR exibido e caducado continua `expired` — tentar de novo ali é o certo;
 *  4. aparelho JÁ PAREADO que é desvinculado NÃO vira "pareamento falhado": o
 *     relay continua calado, porque quem mostra esse desfecho é a ponte do
 *     worker (que grava `STOPPED`), não a stream de pareamento.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/wacalls/session", () => ({ resolveWacallsSession: vi.fn(async () => null) }));
vi.mock("@/lib/wacalls/client", () => ({ getWacallsClient: vi.fn(() => ({})) }));
vi.mock("@/lib/env", () => ({
  env: { WACALLS_API_BASE_URL: "http://voz.invalid", WACALLS_API_TOKEN: "token-de-teste" },
}));

import { requireRole } from "@/lib/auth/require-role";
import { nomeDaSessaoDeVoz } from "@/lib/wacalls/nome-da-sessao";

import { GET } from "@/app/api/v1/voice/events/route";

const ORG = "3f1c1a10-0000-4000-8000-00000000b1a1";
const NOME_DA_SESSAO = nomeDaSessaoDeVoz(ORG);

/** O upstream falso: um stream SSE que o teste empurra evento a evento. */
function upstreamControlado() {
  const codificador = new TextEncoder();
  let controlador!: ReadableStreamDefaultController<Uint8Array>;
  const corpo = new ReadableStream<Uint8Array>({
    start(c) {
      controlador = c;
    },
  });
  return {
    resposta: new Response(corpo, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }),
    enviar(ev: Record<string, unknown>) {
      controlador.enqueue(codificador.encode(`data: ${JSON.stringify(ev)}\n\n`));
    },
  };
}

/** Lê o que o relay mandou ao navegador até ele fechar (ou até o teto). */
async function drenar(res: Response, tetoMs: number): Promise<Record<string, unknown>[]> {
  const leitor = res.body!.getReader();
  const decodificador = new TextDecoder();
  let texto = "";
  const fim = Date.now() + tetoMs;
  for (;;) {
    const restante = Math.max(1, fim - Date.now());
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    const estourou = new Promise<"tempo">((resolver) => {
      temporizador = setTimeout(() => resolver("tempo"), restante);
    });
    const pedaco = await Promise.race([leitor.read(), estourou]);
    if (temporizador) clearTimeout(temporizador);
    if (pedaco === "tempo") {
      await leitor.cancel().catch(() => {});
      break;
    }
    if (pedaco.done) break;
    texto += decodificador.decode(pedaco.value, { stream: true });
  }
  return texto
    .split("\n\n")
    .map((bloco) => bloco.trim())
    .filter((bloco) => bloco.startsWith("data:"))
    .map((bloco) => JSON.parse(bloco.slice(5).trim()) as Record<string, unknown>);
}

beforeEach(() => {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: ORG, name: "Org de teste", role: "admin", org_status: "active" },
    user: { id: "11111111-1111-4111-8111-111111111111", email: "admin@example.test" },
  } as never);
});

describe("#4937 — o fim do pareamento chega à tela, com motivo", () => {
  it("pareamento que morre ANTES de gerar código não é silêncio: 'failed' + sem_codigo", async () => {
    const upstream = upstreamControlado();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => upstream.resposta),
    );
    // A sessão nasce com o nome desta organização e SEM jid — é o pareamento
    // desta stream. Depois o serviço encerra sem ter mandado QR nenhum.
    const resposta = await GET();
    upstream.enviar({
      type: "session-list",
      sessions: [
        { id: "sess-1", name: NOME_DA_SESSAO, jid: "", state: "connecting", paired: false },
      ],
    });
    upstream.enviar({
      type: "auth-state",
      sessionId: "sess-1",
      paired: false,
      state: "logged_out",
    });
    const frames = await drenar(resposta, 1200);

    expect(frames).toContainEqual({ type: "failed", motivo: "sem_codigo" });
  });

  it("quando o serviço manda o texto da recusa, o motivo é client_outdated", async () => {
    const upstream = upstreamControlado();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => upstream.resposta),
    );
    const resposta = await GET();
    upstream.enviar({
      type: "session-list",
      sessions: [
        { id: "sess-2", name: NOME_DA_SESSAO, jid: "", state: "connecting", paired: false },
      ],
    });
    upstream.enviar({
      type: "auth-state",
      sessionId: "sess-2",
      paired: false,
      state: "logged_out",
      error: "Client outdated (405)",
    });
    const frames = await drenar(resposta, 1200);

    expect(frames).toContainEqual({ type: "failed", motivo: "client_outdated" });
  });

  it("código que venceu depois de exibido continua 'expired'", async () => {
    const upstream = upstreamControlado();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => upstream.resposta),
    );
    const resposta = await GET();
    upstream.enviar({
      type: "session-list",
      sessions: [
        { id: "sess-3", name: NOME_DA_SESSAO, jid: "", state: "connecting", paired: false },
      ],
    });
    upstream.enviar({
      type: "auth-state",
      sessionId: "sess-3",
      paired: false,
      state: "qr",
      qr: "2@abc",
    });
    upstream.enviar({
      type: "auth-state",
      sessionId: "sess-3",
      paired: false,
      state: "logged_out",
    });
    const frames = await drenar(resposta, 1200);

    expect(frames.some((f) => f["type"] === "expired")).toBe(true);
    expect(frames.some((f) => f["type"] === "failed")).toBe(false);
  });

  it("aparelho já pareado que foi desvinculado não vira 'pareamento falhado'", async () => {
    const upstream = upstreamControlado();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => upstream.resposta),
    );
    const resposta = await GET();
    upstream.enviar({
      type: "session-list",
      sessions: [
        {
          id: "sess-4",
          name: NOME_DA_SESSAO,
          jid: "5511988887777@s.whatsapp.net",
          state: "open",
          paired: true,
        },
      ],
    });
    upstream.enviar({
      type: "auth-state",
      sessionId: "sess-4",
      paired: false,
      state: "logged_out",
    });
    const frames = await drenar(resposta, 400);

    expect(frames.some((f) => f["type"] === "failed")).toBe(false);
    expect(frames.some((f) => f["type"] === "expired")).toBe(false);
  });
});
