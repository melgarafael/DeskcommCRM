import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { connectWahaChannel, renomearSessaoParaOTeto } from "./connect-waha";
import { proxyParaGravar } from "./proxy-de-saida";
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
const mocks = vi.hoisted(() => ({ env: { AI_CRED_AES_KEY: "" } }));
vi.mock("@/lib/env", () => ({ env: mocks.env }));
mocks.env.AI_CRED_AES_KEY = randomBytes(32).toString("base64");
const org = "20000000-0000-4000-8000-000000000001";
const key = "20000000-0000-4000-8000-000000000002";
const channel = { id: key, organization_id: org, waha_session_name: "owned", status: "STARTING", archived_at: null };
/**
 * A linha como o banco a devolve. `reservado` é o que
 * `fn_reserve_channel_connection` retorna — e ela sobrescreve `status` com
 * `STARTING` antes do `returning`, então o status que chega ao código de
 * conexão NUNCA é o status real do canal. `phone_number`, sim.
 */
function fixture(linha: Partial<typeof channel> & {
  phone_number?: string | null; metadata?: Record<string, unknown>;
  warmup_started_at?: string | null | undefined; is_warmup_complete?: boolean | undefined;
} = {}) {
  const finishes: Record<string, unknown>[] = [];
  const noBanco = {
    ...channel, phone_number: null as string | null,
    warmup_started_at: null as string | null | undefined, is_warmup_complete: false as boolean | undefined, ...linha,
  };
  const reservado = { ...noBanco, status: "STARTING" };
  const nomeInicial = reservado.waha_session_name;
  /** Nomes gravados por UPDATE, na ordem. Vazio = ninguém renomeou. */
  const renomeios: string[] = [];
  const db = { rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "fn_reserve_channel_connection") return { data: { channel: reservado, receipt_id: key, lease_token: key, replay: false }, error: null };
    finishes.push(args);
    return { data: { ...noBanco, waha_session_name: renomeios.at(-1) ?? nomeInicial, status: args.p_status }, error: null };
  }),
    // Simula o WHERE de verdade: cada filtro é conferido contra `noBanco`, e a
    // linha só é atualizada se TODOS casarem. Sem isso o teste não distingue
    // "a guarda está no UPDATE" de "a guarda sumiu do UPDATE".
    from: vi.fn(() => {
      let casa = true;
      let pendente: Record<string, unknown> | null = null;
      const builder = {
        update(row: Record<string, unknown>) { pendente = row; return builder; },
        eq(coluna: string, valor: unknown) { casa &&= (noBanco as Record<string, unknown>)[coluna] === valor; return builder; },
        is(coluna: string, valor: unknown) { casa &&= ((noBanco as Record<string, unknown>)[coluna] ?? null) === valor; return builder; },
        neq(coluna: string, valor: unknown) { casa &&= (noBanco as Record<string, unknown>)[coluna] !== valor; return builder; },
        select() { return builder; },
        async maybeSingle() {
          if (casa && pendente) renomeios.push(pendente.waha_session_name as string);
          return { data: casa ? { id: noBanco.id } : null, error: null };
        },
      };
      return builder;
    }),
  } as unknown as SupabaseClient;
  const transport = { getVerifiedSession: vi.fn(async (): Promise<{ name: string; status: string } | null> => null), logoutSession: vi.fn(async () => {}),
    createSession: vi.fn(async (nome: string) => ({ created: true, session: { name: nome, status: "STOPPED" } })),
    startExistingSession: vi.fn(async (nome: string) => ({ name: nome, status: "SCAN_QR_CODE" })),
    deleteSession: vi.fn(async () => {}), stopSession: vi.fn(async () => {}) };
  return { db, transport, finishes, renomeios, input: { organizationId: org, idempotencyKey: key, userId: key, requestId: key } };
}
describe("conexão recuperável", () => {
  it("publica somente o status confirmado pelo transporte e pelo DB", async () => {
    const f = fixture(); const result = await connectWahaChannel(f.db, f.db, f.transport, f.input);
    expect(result.channel.status).toBe("SCAN_QR_CODE");
    expect(f.finishes.map((c) => c.p_status)).toEqual(["remote_created", "SCAN_QR_CODE"]);
  });
  it("timeout de criação não atesta ausência e preserva FAILED para reparo", async () => {
    const f = fixture(); f.transport.createSession.mockRejectedValue(new Error("timeout"));
    await expect(connectWahaChannel(f.db, f.db, f.transport, f.input)).rejects.toThrow("connection_repair_required");
    expect(f.transport.deleteSession).not.toHaveBeenCalled();
    expect(f.finishes.at(-1)).toMatchObject({ p_status: "FAILED" });
  });
  it("falha após criação própria preserva remoto e marca FAILED", async () => {
    const f = fixture(); f.transport.startExistingSession.mockRejectedValue(new Error("bad_start"));
    await expect(connectWahaChannel(f.db, f.db, f.transport, f.input)).rejects.toThrow("connection_repair_required");
    expect(f.transport.deleteSession).not.toHaveBeenCalled();
    expect(f.finishes.at(-1)).toMatchObject({ p_status: "FAILED" });
  });
  it("nova tentativa reutiliza a mesma identidade após falha", async () => {
    const f = fixture(); f.transport.startExistingSession.mockRejectedValue(new Error("bad_start"));
    await expect(connectWahaChannel(f.db, f.db, f.transport, f.input)).rejects.toThrow("connection_repair_required");
    f.transport.createSession.mockResolvedValue({ created: false, session: { name: "owned", status: "STOPPED" } });
    f.transport.startExistingSession.mockResolvedValue({ name: "owned", status: "SCAN_QR_CODE" });
    expect((await connectWahaChannel(f.db, f.db, f.transport, f.input)).channel.status).toBe("SCAN_QR_CODE");
    expect(f.transport.createSession).toHaveBeenNthCalledWith(2, "owned");
    expect(f.transport.startExistingSession).toHaveBeenNthCalledWith(2, "owned");
    expect(f.transport.deleteSession).not.toHaveBeenCalled();
  });
  it("o proxy do número chega ao corpo da criação, e sem proxy o corpo é o de sempre (#4916)", async () => {
    const comProxy = fixture({ metadata: { proxy: proxyParaGravar({ scheme: "socks5", servidor: "1.1.1.1:1080", usuario: "u", senha: "s" }) } });
    const resultado = await connectWahaChannel(comProxy.db, comProxy.db, comProxy.transport, comProxy.input);
    expect(comProxy.transport.createSession).toHaveBeenCalledWith("owned", {
      proxy: { scheme: "socks5", servidor: "1.1.1.1:1080", usuario: "u", senha: "s" },
    });
    // A senha é write-only: a resposta da criação não carrega o proxy.
    expect(JSON.stringify(resultado)).not.toContain("senha");
    expect(resultado.channel.metadata).not.toHaveProperty("proxy");
    const semProxy = fixture();
    await connectWahaChannel(semProxy.db, semProxy.db, semProxy.transport, semProxy.input);
    // Sem proxy e sem acervo, a chamada continua SEM segundo argumento: a
    // instalação que não usa o recurso não muda de comportamento.
    expect(semProxy.transport.createSession).toHaveBeenCalledWith("owned");
    // Proxy do CRM removido: `null` vai ao transporte para a sessão existente perdê-lo.
    const removido = fixture({ metadata: { proxy_removido: true } });
    await connectWahaChannel(removido.db, removido.db, removido.transport, removido.input);
    expect(removido.transport.createSession).toHaveBeenCalledWith("owned", { proxy: null });
  });
  it("proxy gravado na rede interna é recusado na hora de usar: falha sem parar nem criar a sessão (#4916)", async () => {
    const interno = fixture({ metadata: { proxy: proxyParaGravar({ scheme: "http", servidor: "10.0.0.1:3128", usuario: null, senha: null }) } });
    await expect(connectWahaChannel(interno.db, interno.db, interno.transport, { ...interno.input, restart: true })).rejects.toThrow();
    expect(interno.transport.stopSession).not.toHaveBeenCalled();
    expect(interno.transport.createSession).not.toHaveBeenCalled();
  });
  it("sessão já existente não é propriedade de compensação da chamada", async () => {
    const f = fixture(); f.transport.createSession.mockResolvedValue({ created: false, session: { name: "owned", status: "STOPPED" } });
    f.transport.startExistingSession.mockRejectedValue(new Error("bad_start"));
    await expect(connectWahaChannel(f.db, f.db, f.transport, f.input)).rejects.toThrow("connection_repair_required");
    expect(f.transport.deleteSession).not.toHaveBeenCalled();
  });
  it("lease perdida proíbe compensação destrutiva", async () => {
    const f = fixture(); f.transport.startExistingSession.mockRejectedValue(new Error("bad_start"));
    vi.mocked(f.db.rpc).mockImplementation(((name: string) => Promise.resolve( name === "fn_reserve_channel_connection"
      ? { data: { channel, receipt_id: key, lease_token: key, replay: false }, error: null } as never
      : { data: null, error: { message: "connection_lease_lost", code: "55P03" } })) as unknown as typeof f.db.rpc);
    await expect(connectWahaChannel(f.db, f.db, f.transport, f.input)).rejects.toThrow();
    expect(f.transport.deleteSession).not.toHaveBeenCalled();
  });
  /** Os passos que o transporte recebeu, na ordem. */
  const passos = (f: ReturnType<typeof fixture>) =>
    (["stopSession", "createSession", "logoutSession", "startExistingSession"] as const)
      .flatMap((nome) => f.transport[nome].mock.invocationCallOrder.map((ordem) => ({ nome, ordem })))
      .sort((a, b) => a.ordem - b.ordem).map((p) => p.nome);
  const jaExiste = (f: ReturnType<typeof fixture>, status: string) =>
    f.transport.createSession.mockImplementation(async (nome: string) => ({ created: false, session: { name: nome, status } }));

  it.each([{ status: "FAILED", restart: false }, { status: "STOPPED", restart: true }])(
    "⭐ vinculação que morreu pela metade ($status, restart $restart) é descartada antes de subir de novo", async ({ status, restart }) => {
      const f = fixture(); jaExiste(f, status);
      const { channel: conectado } = await connectWahaChannel(f.db, f.db, f.transport, { ...f.input, restart });
      expect(conectado.status).toBe("SCAN_QR_CODE");
      expect(passos(f)).toEqual(restart
        ? ["stopSession", "createSession", "logoutSession", "startExistingSession"]
        : ["createSession", "stopSession", "logoutSession", "startExistingSession"]);
    });
  it("⭐ número que já pareou não perde a credencial, nem no recomeço", async () => {
    const f = fixture({ phone_number: "+5511999990000" }); jaExiste(f, "STOPPED");
    await connectWahaChannel(f.db, f.db, f.transport, { ...f.input, restart: true });
    expect(f.transport.logoutSession).not.toHaveBeenCalled();
  });
  // `phone_number` só é gravado pela leitura de Conexões: quem conectou pelo assistente
  // trabalha com ele nulo. O aquecimento é o que diz que o número já funcionou.
  it.each([
    ["aquecimento começado", { warmup_started_at: "2026-12-28T12:00:00Z" }],
    ["aquecimento completo", { is_warmup_complete: true }],
    ["linha sem os campos do aquecimento", { warmup_started_at: undefined, is_warmup_complete: undefined }],
  ])("⭐ telefone ainda não gravado, %s: a credencial fica", async (_caso, linha) => {
    const f = fixture(linha); jaExiste(f, "STOPPED");
    await connectWahaChannel(f.db, f.db, f.transport, f.input);
    expect(passos(f)).toEqual(["createSession", "startExistingSession"]);
  });
  it("⭐ voltar à tela com o código valendo não mexe na sessão que o espera", async () => {
    const f = fixture(); jaExiste(f, "SCAN_QR_CODE");
    await connectWahaChannel(f.db, f.db, f.transport, f.input);
    expect(passos(f)).toEqual(["createSession", "startExistingSession"]);
  });
  it("pedir outro código logo depois de conectar não derruba o número", async () => {
    const f = fixture(); jaExiste(f, "WORKING");
    f.transport.getVerifiedSession.mockResolvedValue({ name: "owned", status: "WORKING" });
    f.transport.startExistingSession.mockImplementation(async (nome: string) => ({ name: nome, status: "WORKING" }));
    expect((await connectWahaChannel(f.db, f.db, f.transport, { ...f.input, restart: true })).channel.status).toBe("WORKING");
    expect(passos(f)).toEqual(["createSession", "startExistingSession"]);
  });
  it("replay confirmado não toca no transporte", async () => {
    const f = fixture();
    vi.mocked(f.db.rpc).mockResolvedValue({ data: { channel: { ...channel, status: "SCAN_QR_CODE" }, receipt_id: key, replay: true }, error: null } as never);
    expect((await connectWahaChannel(f.db, f.db, f.transport, f.input)).replay).toBe(true);
    expect(f.transport.createSession).not.toHaveBeenCalled();expect(f.transport.deleteSession).not.toHaveBeenCalled();
  });
});

/**
 * O nome de 69 caracteres que a 0228/0230 gerava (`org_<32>_<32>`). É o que o
 * WAHA recusa com `400 name must be shorter than or equal to 54 characters`.
 */
const NOME_LEGADO = `org_${org.replaceAll("-", "")}_${key.replaceAll("-", "")}`;

describe("nome de sessão fora do teto do WAHA", () => {
  it("o nome legado tem mesmo 69 caracteres", () => {
    expect(NOME_LEGADO).toHaveLength(69);
  });

  it("canal que nunca pareou é CURADO: o transporte recebe um nome dentro do teto", async () => {
    const f = fixture({ waha_session_name: NOME_LEGADO, phone_number: null });
    const resultado = await connectWahaChannel(f.db, f.db, f.transport, f.input);
    expect(f.renomeios).toHaveLength(1);
    const novo = f.renomeios[0]!;
    expect(novo.length).toBeLessThanOrEqual(54);
    expect(novo).toMatch(/^org_[0-9a-f]{8}_[0-9a-f]{32}$/);
    expect(f.transport.createSession).toHaveBeenCalledWith(novo);
    expect(f.transport.startExistingSession).toHaveBeenCalledWith(novo);
    expect(f.transport.createSession).not.toHaveBeenCalledWith(NOME_LEGADO);
    expect(resultado.channel.status).toBe("SCAN_QR_CODE");
  });

  it("canal PAREADO e parado NÃO é renomeado: recusa com motivo, sem tocar o transporte", async () => {
    // O caso que a guarda por `status` sozinha perde. A reserva devolve
    // `status: "STARTING"` mesmo para um canal que estava parado, então quem
    // protege aqui é `phone_number` — e renomear desligaria o CRM da sessão
    // que existe no disco do WAHA.
    const f = fixture({ waha_session_name: NOME_LEGADO, phone_number: "5511999990000", status: "STOPPED" });
    await expect(connectWahaChannel(f.db, f.db, f.transport, f.input)).rejects.toMatchObject({
      code: "connection_session_name_too_long", status: 409,
      technical: { waha_session_name: NOME_LEGADO, comprimento: 69, teto: 54 },
    });
    expect(f.renomeios).toEqual([]);
    expect(f.transport.createSession).not.toHaveBeenCalled();
    expect(f.transport.startExistingSession).not.toHaveBeenCalled();
    expect(f.transport.stopSession).not.toHaveBeenCalled();
    expect(f.transport.deleteSession).not.toHaveBeenCalled();
    expect(f.finishes.at(-1)).toMatchObject({ p_status: "FAILED", p_reason: "session_name_too_long" });
  });

  it("canal pareado E WORKING também não é renomeado", async () => {
    const f = fixture({ waha_session_name: NOME_LEGADO, phone_number: "5511999990000", status: "WORKING" });
    await expect(connectWahaChannel(f.db, f.db, f.transport, f.input)).rejects.toMatchObject({ code: "connection_session_name_too_long" });
    expect(f.renomeios).toEqual([]);
  });

  it("nome exatamente no teto (54) segue pelo caminho normal, sem renomeio", async () => {
    const nome = "o".repeat(54);
    const f = fixture({ waha_session_name: nome });
    expect((await connectWahaChannel(f.db, f.db, f.transport, f.input)).channel.status).toBe("SCAN_QR_CODE");
    expect(f.transport.createSession).toHaveBeenCalledWith(nome);
    expect(f.renomeios).toEqual([]);
  });

  it("nome que o banco gera desde a 0232 (45) segue pelo caminho normal", async () => {
    const nome = `org_${org.replaceAll("-", "").slice(0, 8)}_${key.replaceAll("-", "")}`;
    expect(nome).toHaveLength(45);
    const f = fixture({ waha_session_name: nome });
    expect((await connectWahaChannel(f.db, f.db, f.transport, f.input)).channel.status).toBe("SCAN_QR_CODE");
    expect(f.transport.startExistingSession).toHaveBeenCalledWith(nome);
    expect(f.renomeios).toEqual([]);
  });
});

/**
 * A decisão em memória (`podeRenomearSessaoDoWaha`) e a guarda no WHERE do
 * UPDATE são DOIS caminhos com a mesma saída — e por isso apagar um deixa os
 * testes do caminho de conectar verdes. Estes casos chamam o UPDATE direto,
 * sem passar pela decisão, que é o único jeito de a guarda do WHERE ser vigiada
 * de fato.
 */
describe("renomearSessaoParaOTeto — a guarda também mora no WHERE", () => {
  const alvo = { id: key, organization_id: org, waha_session_name: NOME_LEGADO };

  it("linha PAREADA não casa no UPDATE: ninguém é renomeado e a função recusa", async () => {
    const f = fixture({ waha_session_name: NOME_LEGADO, phone_number: "5511999990000", status: "STOPPED" });
    await expect(renomearSessaoParaOTeto(f.db, alvo)).rejects.toMatchObject({
      code: "connection_session_name_too_long", status: 409,
      technical: { renomeio_recusado: true },
    });
    expect(f.renomeios).toEqual([]);
  });

  it("linha WORKING não casa no UPDATE", async () => {
    const f = fixture({ waha_session_name: NOME_LEGADO, phone_number: null, status: "WORKING" });
    // A reserva sobrescreve o status com STARTING, então aqui o `neq` precisa
    // ver o estado da TABELA — que é o que este dublê guarda.
    await expect(renomearSessaoParaOTeto(f.db, alvo)).rejects.toMatchObject({ code: "connection_session_name_too_long" });
    expect(f.renomeios).toEqual([]);
  });

  it("linha que nunca pareou casa e recebe o nome novo", async () => {
    const f = fixture({ waha_session_name: NOME_LEGADO, phone_number: null, status: "FAILED" });
    const novo = await renomearSessaoParaOTeto(f.db, alvo);
    expect(novo).toMatch(/^org_[0-9a-f]{8}_[0-9a-f]{32}$/);
    expect(f.renomeios).toEqual([novo]);
  });
});

describe("I1: conectar/reativar ressincroniza o filtro de grupos", () => {
  it("canal com grupos LIGADOS no banco pede ao WhatsApp para receber grupos depois de iniciar a sessão", async () => {
    // Reativação de canal arquivado mantém o id e as linhas ligadas; o caminho é o mesmo.
    const f = fixture();
    const fromOriginal = (f.db as unknown as { from: (t: string) => unknown }).from;
    const filtros: Array<[string, unknown]> = [];
    (f.db as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      if (t !== "channel_session_groups") return fromOriginal(t);
      const b = {
        select: () => b,
        eq: (c: string, v: unknown) => { filtros.push([c, v]); return b; },
        then: (res: (v: unknown) => unknown) => Promise.resolve({ count: 1, error: null }).then(res),
      };
      return b;
    };
    const definirRecebimentoDeGrupos = vi.fn(async () => true);
    await connectWahaChannel(f.db, f.db, { ...f.transport, definirRecebimentoDeGrupos }, f.input);
    expect(definirRecebimentoDeGrupos).toHaveBeenCalledWith("owned", true);
    expect(filtros).toContainEqual(["organization_id", org]);
    expect(f.transport.startExistingSession.mock.invocationCallOrder[0])
      .toBeLessThan(definirRecebimentoDeGrupos.mock.invocationCallOrder[0]!);
  });
});

describe("limite de números do plano", () => {
  it("⭐ o PT402 da reserva sobe CRU — a rota precisa da mensagem com o número", async () => {
    // O gatilho de canais (spec cobrança §5) recusa de dentro de
    // `fn_reserve_channel_connection`. Embrulhado em ChannelConnectionError, o
    // número se perdia e a tela dizia "Não foi possível concluir a conexão".
    const f = fixture();
    const recusa = { code: "PT402", message: "limite_do_plano:canais:1" };
    vi.mocked(f.db.rpc).mockImplementationOnce((async () => ({ data: null, error: recusa })) as never);
    await expect(connectWahaChannel(f.db, f.db, f.transport, f.input)).rejects.toBe(recusa);
    expect(f.transport.createSession).not.toHaveBeenCalled();
  });
});

describe("a opção por conexão do acervo (#999)", () => {
  it("pede o store na criação SÓ quando o canal tem a opção ligada", async () => {
    const ligado = fixture({ metadata: { guardar_historico: true } });
    await connectWahaChannel(ligado.db, ligado.db, ligado.transport, ligado.input);
    expect(ligado.transport.createSession).toHaveBeenCalledWith("owned", { guardarHistorico: true });

    const desligado = fixture();
    await connectWahaChannel(desligado.db, desligado.db, desligado.transport, desligado.input);
    expect(desligado.transport.createSession).toHaveBeenCalledWith("owned");
  });
});
