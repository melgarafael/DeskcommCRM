/**
 * O CANAL DO YOUTUBE NASCE COM IDENTIDADE — a sessão REAL que a leitura usa.
 *
 * ─── O defeito medido ───────────────────────────────────────────────────────
 *
 * `carregarCanalDoYoutube` (./comentarios.ts) exige
 * `metadata.youtube_channel_id`, e nada no produto gravava essa chave: o
 * `store.ts` gravava só `social_platform` no metadata do canal. Toda sessão
 * real era recusada com `CanalDoYoutubeAusente`, e a fatia aprovada do #5773
 * era código que nunca rodava em produção (issue #5756).
 *
 * Pior: o YouTube é `inbox: false` no catálogo, então o caminho que cria canal
 * social (`connectSocialInbox`) recusava a conta antes de gravar qualquer
 * coisa — não havia nem sessão para ler.
 *
 * ─── O que este arquivo prova, pela porta de produção ───────────────────────
 *
 * 1. Conectar uma conta do YouTube cria o canal com a identidade vinda do
 *    provedor, e a leitura dos comentários funciona NESSA sessão.
 * 2. Sessão antiga (metadata como o `store.ts` gravava: só `social_platform`)
 *    é REPARADA ao reconectar, e passa a ler.
 * 3. Sessão antiga sem o campo recusa com motivo acionável — "reconecte a
 *    conta", nunca um "desligado" que não diz o que fazer.
 * 4. Organização A não carrega o canal da B.
 * 5. Conta do YouTube sem o id do canal no provedor recusa a conexão e NÃO
 *    cria sessão pela metade.
 *
 * O provedor e o banco são DUBLADOS: nenhuma rede, nenhum Postgres.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: async () => "provider-key",
  encryptWebhookSecret: async () => "enc",
}));
vi.mock("@/lib/channels/health", () => ({ resolverSaudeDaConexaoRemovida: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("../../zernio/credentials", () => ({ zernioBaseUrl: () => "https://zernio.test" }));

import type { SupabaseClient } from "@supabase/supabase-js";

import { connectSocialInbox } from "../store";
import {
  CanalDoYoutubeAusente,
  carregarCanalDoYoutube,
  lerComentariosDoVideo,
} from "./comentarios";
import { identidadeDoCanalSocial } from "./identidade";

const ORG = "org-a";
const OUTRA_ORG = "org-b";
const CONTA = "a".repeat(24);
const VIDEO = "dQw4w9WgXcQ";
const CANAL = `UC${"c".repeat(22)}`;
const AUTOR = `UC${"u".repeat(22)}`;

type Linha = Record<string, unknown>;

/**
 * Banco de mentira que APLICA insert/update de verdade numa lista em memória.
 *
 * É o que permite o teste seguir o caminho de produção — `connectSocialInbox`
 * cria/repara a linha, e `carregarCanalDoYoutube` lê a MESMA linha — em vez de
 * montar à mão o metadata que o teste quer ver. Um dublê que devolve o que o
 * teste espera não prova caminho nenhum.
 */
function bancoFalso(inicial: Linha[] = []) {
  const canais: Linha[] = inicial.map((linha) => ({ ...linha }));
  let sequencia = 0;

  type Filtro = { chave: string; valor: unknown };
  class Consulta {
    filtros: Filtro[] = [];
    campos = "";
    patch: Linha | null = null;
    inserir: Linha | null = null;
    constructor(private tabela: string) {}

    select(campos = "") {
      this.campos = campos;
      return this;
    }
    insert(linha: Linha) {
      this.inserir = linha;
      return this;
    }
    update(patch: Linha) {
      this.patch = patch;
      return this;
    }
    eq(chave: string, valor: unknown) {
      this.filtros.push({ chave, valor });
      return this;
    }
    is(chave: string, valor: unknown) {
      this.filtros.push({ chave, valor });
      return this;
    }
    private casa(linha: Linha) {
      return this.filtros.every((f) => (linha[f.chave] ?? null) === (f.valor ?? null));
    }
    private inserida(): Linha {
      sequencia += 1;
      const nova: Linha = {
        id: `sess-${sequencia}`,
        archived_at: null,
        status: "STARTING",
        ...this.inserir,
      };
      canais.push(nova);
      return nova;
    }
    private aplicaPatch() {
      for (const linha of canais) if (this.casa(linha)) Object.assign(linha, this.patch);
      return { data: null, error: null };
    }
    async maybeSingle() {
      if (this.tabela === "channel_integrations")
        return { data: { profile_id: "perfil-1", credential_encrypted: "x" }, error: null };
      if (this.inserir) return { data: null, error: null };
      if (this.patch) return this.aplicaPatch();
      const achada = canais.find((linha) => this.casa(linha));
      return { data: achada ? { ...achada } : null, error: null };
    }
    async single() {
      if (this.inserir) {
        const nova = this.inserida();
        return { data: { id: nova.id }, error: null };
      }
      const achada = canais.find((linha) => this.casa(linha));
      return { data: achada ? { ...achada } : null, error: null };
    }
    // Aguardar a consulta (select de lista / update sem `.select`) a executa.
    then(resolve: (r: unknown) => void) {
      if (this.inserir) {
        this.inserida();
        resolve({ data: null, error: null });
        return;
      }
      if (this.patch) {
        resolve(this.aplicaPatch());
        return;
      }
      const linhas = canais.filter((linha) => this.casa(linha)).map((linha) => ({ ...linha }));
      resolve({ data: linhas, error: null });
    }
  }

  const db = {
    from: (tabela: string) => new Consulta(tabela),
  } as unknown as SupabaseClient;

  return { db, canais, linhas: () => canais.map((linha) => ({ ...linha })) };
}

const contaDoYoutube = (extra: Linha = {}) => ({
  _id: CONTA,
  platform: "youtube",
  username: "@canal",
  displayName: "Canal",
  isActive: true,
  profileId: "perfil-1",
  platformUserId: CANAL,
  ...extra,
});

function provedor(contas: Linha[]) {
  h.fetch.mockImplementation(async (url: string) => {
    const caminho = String(url).replace("https://zernio.test/v1/", "");
    if (caminho.startsWith("accounts?profileId="))
      return new Response(JSON.stringify({ accounts: contas }), { status: 200 });
    throw new Error(`chamada inesperada ao provedor: ${caminho}`);
  });
}

const threadDoVideo = {
  id: "UgxThread1",
  snippet: {
    videoId: VIDEO,
    channelId: CANAL,
    topLevelComment: {
      id: "UgxTopLevel1",
      snippet: {
        authorDisplayName: "Ana",
        authorChannelId: { value: AUTOR },
        textOriginal: "Adorei o vídeo!",
        textDisplay: "Adorei o vídeo!",
        publishedAt: "2026-12-01T10:00:00Z",
      },
    },
  },
};

const buscar = () =>
  vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ items: [threadDoVideo], nextPageToken: null }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );

beforeEach(() => {
  h.fetch.mockReset();
  vi.stubGlobal("fetch", h.fetch);
});

afterEach(() => vi.unstubAllGlobals());

it("conectar a conta do YouTube cria a sessão com a identidade e a leitura do vídeo funciona nela", async () => {
  provedor([contaDoYoutube()]);
  const { db, linhas } = bancoFalso();

  const criado = await connectSocialInbox(db, ORG, CONTA, "https://crm.exemplo.com");
  const sessao = linhas()[0];

  // A identidade vem do provedor (platformUserId) e fica no metadata do canal.
  expect(sessao).toMatchObject({
    id: criado.channel_id,
    organization_id: ORG,
    zernio_account_id: CONTA,
    metadata: { social_platform: "youtube", youtube_channel_id: CANAL },
  });
  // Canal que só lê comentário não assina webhook: nada de `message.received`.
  expect(h.fetch.mock.calls.map(([url]) => String(url))).toEqual([
    `https://zernio.test/v1/accounts?profileId=perfil-1`,
  ]);

  // A leitura passa pelo carregador aprovado, na sessão que acabou de nascer.
  const canal = await carregarCanalDoYoutube(db, {
    organizationId: ORG,
    sessaoId: criado.channel_id as string,
  });
  const lidos = await lerComentariosDoVideo({
    organizationId: ORG,
    canal,
    videoId: VIDEO,
    chaveDaApi: "chave-de-teste",
    buscar: buscar(),
  });

  expect(canal.canalId).toBe(CANAL);
  expect(lidos.comentarios).toHaveLength(1);
  expect(lidos.comentarios[0]).toMatchObject({ platform: "youtube", comentarioId: "UgxTopLevel1" });
});

it("reconectar uma sessão antiga grava a identidade que faltava e a leitura passa a funcionar", async () => {
  // O metadata EXATO que o `store.ts` gravava antes desta fatia: só a rede.
  const { db, linhas } = bancoFalso([
    {
      id: "sess-antiga",
      organization_id: ORG,
      zernio_account_id: CONTA,
      provider: "zernio_social",
      display_name: "youtube · canal",
      status: "WORKING",
      metadata: { social_platform: "youtube" },
      updated_at: "2026-11-01T00:00:00Z",
    },
  ]);
  provedor([contaDoYoutube()]);

  await connectSocialInbox(db, ORG, CONTA, "https://crm.exemplo.com");

  const sessao = linhas()[0];
  expect(sessao?.id).toBe("sess-antiga");
  expect(sessao?.metadata).toMatchObject({
    social_platform: "youtube",
    youtube_channel_id: CANAL,
  });

  const canal = await carregarCanalDoYoutube(db, {
    organizationId: ORG,
    sessaoId: "sess-antiga",
  });
  expect(canal.canalId).toBe(CANAL);
});

it("sessão antiga já conectada ao atendimento também é reparada, sem recusar por already_connected", async () => {
  // A sessão que o caminho ANTIGO deixaria: WORKING, com assinatura de webhook
  // gravada e sem a identidade. `already_connected` não pode ser a resposta —
  // seria a sessão seguir sem id e a leitura recusar para sempre.
  const { db, linhas } = bancoFalso([
    {
      id: "sess-webhook",
      organization_id: ORG,
      zernio_account_id: CONTA,
      provider: "zernio_social",
      display_name: "youtube · canal",
      status: "WORKING",
      metadata: { social_platform: "youtube", social_webhook_id: "wh-1" },
      updated_at: "2026-11-01T00:00:00Z",
    },
  ]);
  provedor([contaDoYoutube()]);

  const resultado = await connectSocialInbox(db, ORG, CONTA, "https://crm.exemplo.com");

  expect(resultado).toEqual({ channel_id: "sess-webhook", already_connected: true });
  expect(linhas()[0]?.metadata).toMatchObject({
    social_platform: "youtube",
    youtube_channel_id: CANAL,
  });
});

it("sessão antiga sem o campo recusa com motivo acionável, não com 'desligado'", async () => {
  const { db } = bancoFalso([
    {
      id: "sess-antiga",
      organization_id: ORG,
      provider: "zernio_social",
      metadata: { social_platform: "youtube" },
      archived_at: null,
    },
  ]);

  const erro = await carregarCanalDoYoutube(db, {
    organizationId: ORG,
    sessaoId: "sess-antiga",
  }).catch((e: unknown) => e);

  expect(erro).toBeInstanceOf(CanalDoYoutubeAusente);
  expect((erro as Error).message).toMatch(/Reconecte a conta em Redes sociais/);
});

it("a organização A não carrega o canal da B, mesmo sabendo o id da sessão", async () => {
  const { db } = bancoFalso([
    {
      id: "sess-b",
      organization_id: OUTRA_ORG,
      provider: "zernio_social",
      metadata: { social_platform: "youtube", youtube_channel_id: CANAL },
      archived_at: null,
    },
  ]);

  await expect(
    carregarCanalDoYoutube(db, { organizationId: ORG, sessaoId: "sess-b" }),
  ).rejects.toBeInstanceOf(CanalDoYoutubeAusente);
});

it("conta do YouTube sem o id do canal no provedor recusa a conexão e não cria sessão pela metade", async () => {
  provedor([contaDoYoutube({ platformUserId: null })]);
  const { db, linhas } = bancoFalso();

  await expect(connectSocialInbox(db, ORG, CONTA, "https://crm.exemplo.com")).rejects.toThrow(
    /Reconecte a conta em Redes sociais/,
  );
  expect(linhas()).toHaveLength(0);
});

it("a identidade só é derivada para o YouTube: outra rede não ganha a chave", () => {
  expect(identidadeDoCanalSocial({ platform: "instagram", platformUserId: "17841" })).toEqual({});
  expect(identidadeDoCanalSocial({ platform: "youtube", platformUserId: CANAL })).toEqual({
    youtube_channel_id: CANAL,
  });
});