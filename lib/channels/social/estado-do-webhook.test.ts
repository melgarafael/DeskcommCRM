/**
 * O AVISO DE WEBHOOK DESALINHADO — a metade que faltava do #2863.
 *
 * ─── O defeito medido pelo autor ────────────────────────────────────────────
 *
 * `install.sh --yes` com `DOMAIN` novo subiu o CRM no endereço novo, mas a
 * assinatura do Zernio (Instagram/Facebook) continuou em
 * `https://<domínio-antigo>/api/v1/webhooks/channel/<token>` — e os dois canais
 * seguiam `WORKING`, sem aviso. A ação de ressincronizar já existe (PR #2867),
 * mas ninguém sabe que precisa usá-la, porque a tela diz que está tudo bem.
 *
 * ─── O que este arquivo prova ───────────────────────────────────────────────
 *
 * 1. Origem registrada ≠ origem atual: o canal deixa de dizer `WORKING` e o
 *    estado é `webhook_desalinhado`, com o motivo e as duas origens.
 * 2. Origem igual: `alinhado`, nenhum aviso.
 * 3. Assinatura ausente para o token desta linha: avisa, e NÃO oferece
 *    ressincronizar (não há o que regravar).
 * 4. Provedor fora do ar: `webhook_nao_verificado` — o aviso aparece, mas não
 *    afirma um desalinhamento que não mediu.
 * 5. A linha de `channel_sessions` não é escrita: nenhum arquivamento, nenhum
 *    token novo, nenhum vínculo de agente quebrado.
 *
 * O provedor é DUBLADO — nenhuma chamada de rede de verdade nesta suíte.
 */
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: async () => "provider-key",
  encryptWebhookSecret: async () => "enc",
}));
vi.mock("@/lib/channels/health", () => ({ resolverSaudeDaConexaoRemovida: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("../zernio/credentials", () => ({ zernioBaseUrl: () => "https://zernio.test" }));

import { classificarWebhook, estadoDosWebhooksSociais } from "./estado-do-webhook";
import { EVENTOS_DO_WEBHOOK_SOCIAL, ressincronizarAssinaturaSocial } from "./store";

const ORG = "org-1";
const CONTA = "a".repeat(24);
const TOKEN = "b".repeat(48);
const CAMINHO = `/api/v1/webhooks/channel/${TOKEN}`;
const ATUAL = "https://novo.exemplo.com";
const ANTIGA = "https://antigo.exemplo.com";

type Update = { patch: Record<string, unknown>; filters: Record<string, unknown> };
function fakeDb(
  canais: {
    id: string;
    zernio_account_id: string;
    webhook_path_token: string | null;
    metadata?: Record<string, unknown>;
  }[],
) {
  const updates: Update[] = [];
  const db = {
    from(tabela: string) {
      const filters: Record<string, unknown> = {};
      let patch: Record<string, unknown> | null = null;
      let campos = "";
      const q = {
        select: (c?: string) => ((campos = c ?? ""), q),
        update: (p: Record<string, unknown>) => ((patch = p), q),
        eq: (k: string, v: unknown) => ((filters[k] = v), q),
        is: (k: string, v: unknown) => ((filters[k] = v), q),
        maybeSingle: async () => {
          if (tabela === "channel_integrations")
            return { data: { profile_id: "p", credential_encrypted: "x" }, error: null };
          if (tabela === "channel_sessions" && campos.startsWith("webhook_path_token"))
            return {
              data: { webhook_path_token: canais[0]?.webhook_path_token ?? null },
              error: null,
            };
          return { data: null, error: null };
        },
        then: (resolve: (r: unknown) => void) => {
          if (patch) {
            updates.push({ patch, filters: { ...filters } });
            resolve({ data: null, error: null });
            return;
          }
          resolve({ data: tabela === "channel_sessions" ? canais : null, error: null });
        },
      };
      return q;
    },
  };
  return { db: db as never, updates };
}

type Assinatura = { _id: string; url: string; isActive: boolean };
function provedor(assinaturas: Assinatura[], status: number | null = null) {
  h.fetch.mockImplementation(async (_url: string, init: RequestInit) => {
    if (status) return new Response("{}", { status });
    if (init.method === "GET") return new Response(JSON.stringify({ webhooks: assinaturas }));
    if (init.method === "PUT") {
      // PUT parcial, como a documentação do provedor descreve: só o que veio no
      // corpo muda — segredo, eventos e nome ficam.
      const corpo = JSON.parse(init.body as string) as Partial<Assinatura> & { webhookId: string };
      const alvo = assinaturas.find((w) => w._id === corpo.webhookId);
      if (alvo && corpo.url !== undefined) alvo.url = corpo.url;
      if (alvo && corpo.isActive !== undefined) alvo.isActive = corpo.isActive;
      return new Response("{}", { status: 200 });
    }
    throw new Error(`verbo inesperado: ${init.method}`);
  });
}

const puts = () =>
  h.fetch.mock.calls
    .filter(([, init]) => (init as RequestInit).method === "PUT")
    .map(([, init]) => JSON.parse((init as RequestInit).body as string) as Record<string, unknown>);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", h.fetch);
});

it("host diferente: o canal deixa de dizer WORKING e diz por quê", () => {
  const estado = classificarWebhook(`${ANTIGA}${CAMINHO}`, ATUAL);

  expect(estado).toEqual({
    status: "webhook_desalinhado",
    motivo: "origem_diferente",
    origem_registrada: ANTIGA,
    origem_atual: ATUAL,
    pode_ressincronizar: true,
  });
});

it("origem igual: alinhado, sem aviso e sem oferecer ressincronizar", () => {
  const estado = classificarWebhook(`${ATUAL}${CAMINHO}`, ATUAL);

  expect(estado).toEqual({
    status: "alinhado",
    motivo: null,
    origem_registrada: ATUAL,
    origem_atual: ATUAL,
    pode_ressincronizar: false,
  });
});

it("assinatura no domínio antigo: o canal sai WORKING e a linha de channel_sessions não é tocada", async () => {
  provedor([{ _id: "wh-1", url: `${ANTIGA}${CAMINHO}`, isActive: true }]);
  const { db, updates } = fakeDb([
    { id: "ch-1", zernio_account_id: CONTA, webhook_path_token: TOKEN },
  ]);

  const estados = await estadoDosWebhooksSociais(db, ORG, ATUAL);

  // `WORKING` do banco NÃO muda: é ele que deixa o envio sair. O que muda é o
  // estado mostrado (a rota deriva `status_efetivo` dele).
  expect(estados.get("ch-1")).toEqual({
    status: "webhook_desalinhado",
    motivo: "origem_diferente",
    origem_registrada: ANTIGA,
    origem_atual: ATUAL,
    pode_ressincronizar: true,
  });
  // Nenhum arquivamento, nenhum token novo, nenhum vínculo de agente quebrado.
  expect(updates).toHaveLength(0);
});

it("assinatura no domínio atual: alinhado, e sem PUT nem UPDATE", async () => {
  provedor([{ _id: "wh-1", url: `${ATUAL}${CAMINHO}`, isActive: true }]);
  const { db, updates } = fakeDb([
    { id: "ch-1", zernio_account_id: CONTA, webhook_path_token: TOKEN },
  ]);

  const estados = await estadoDosWebhooksSociais(db, ORG, ATUAL);

  expect(estados.get("ch-1")?.status).toBe("alinhado");
  expect(updates).toHaveLength(0);
  expect(h.fetch).toHaveBeenCalledTimes(1);
});

it("sem assinatura para o token desta linha: avisa e NÃO oferece ressincronizar", async () => {
  provedor([
    {
      _id: "wh-outro",
      url: `${ANTIGA}/api/v1/webhooks/channel/${"c".repeat(48)}`,
      isActive: true,
    },
  ]);
  const { db } = fakeDb([{ id: "ch-1", zernio_account_id: CONTA, webhook_path_token: TOKEN }]);

  const estados = await estadoDosWebhooksSociais(db, ORG, ATUAL);

  expect(estados.get("ch-1")).toEqual({
    status: "webhook_sem_assinatura",
    motivo: "assinatura_ausente",
    origem_registrada: null,
    origem_atual: ATUAL,
    pode_ressincronizar: false,
  });
});

it("assinatura desligada já no domínio atual: avisa sem prometer a ação", async () => {
  provedor([{ _id: "wh-1", url: `${ATUAL}${CAMINHO}`, isActive: false }]);
  const { db } = fakeDb([{ id: "ch-1", zernio_account_id: CONTA, webhook_path_token: TOKEN }]);

  const estados = await estadoDosWebhooksSociais(db, ORG, ATUAL);

  expect(estados.get("ch-1")).toEqual({
    status: "webhook_desligado",
    motivo: "assinatura_desligada",
    origem_registrada: ATUAL,
    origem_atual: ATUAL,
    pode_ressincronizar: false,
  });
});

it("provedor fora do ar: não foi possível verificar — e o aviso não afirma desalinhamento", async () => {
  provedor([], 500);
  const { db } = fakeDb([{ id: "ch-1", zernio_account_id: CONTA, webhook_path_token: TOKEN }]);

  const estados = await estadoDosWebhooksSociais(db, ORG, ATUAL);

  expect(estados.get("ch-1")).toEqual({
    status: "webhook_nao_verificado",
    motivo: "leitura_falhou",
    origem_registrada: null,
    origem_atual: ATUAL,
    pode_ressincronizar: false,
  });
});

/**
 * A fatia inteira, na ordem em que a tela usa: o estado acusa o desalinhamento,
 * a ação grava a origem atual casando pelo token, e o estado seguinte já diz
 * `alinhado` — sem nenhuma escrita em `channel_sessions`.
 */
it("do estado desalinhado à ressincronização: mesma linha, mesmo caminho, segredo fora do corpo", async () => {
  const assinaturas = [{ _id: "wh-1", url: `${ANTIGA}${CAMINHO}`, isActive: true }];
  provedor(assinaturas);
  // Assinatura já com a lista atual de eventos: a troca por causa dos eventos
  // (#6283) é outra fatia, em `assinatura-de-comentario.test.ts`.
  const { db, updates } = fakeDb([
    {
      id: "ch-1",
      zernio_account_id: CONTA,
      webhook_path_token: TOKEN,
      metadata: { social_webhook_events: [...EVENTOS_DO_WEBHOOK_SOCIAL] },
    },
  ]);

  expect((await estadoDosWebhooksSociais(db, ORG, ATUAL)).get("ch-1")?.status).toBe(
    "webhook_desalinhado",
  );

  const resultado = await ressincronizarAssinaturaSocial(db, ORG, CONTA, ATUAL);

  expect(resultado).toEqual({ channel_id: "ch-1", resynced: true });
  // Grava pela id, com o MESMO caminho (token) e a origem atual. O corpo não
  // leva segredo: o PUT parcial mantém o que já estava lá.
  expect(puts()).toEqual([{ webhookId: "wh-1", url: `${ATUAL}${CAMINHO}`, isActive: true }]);
  expect(JSON.stringify(puts())).not.toContain("secret");
  expect(assinaturas[0]?.url).toBe(`${ATUAL}${CAMINHO}`);

  // O canal é o mesmo: nenhum arquivamento, nenhum token novo, nenhum vínculo
  // de agente quebrado. E o aviso fecha sozinho na leitura seguinte.
  expect(updates).toHaveLength(0);
  expect((await estadoDosWebhooksSociais(db, ORG, ATUAL)).get("ch-1")?.status).toBe("alinhado");
});
