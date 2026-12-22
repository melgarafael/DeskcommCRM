/**
 * A LIGAÇÃO DE SAÍDA MONTA O DESTINO DIREITO COM O TRONCO SALVO PELA TELA.
 *
 * Defeito (#6839): `originateCall` fazia `trunkEndpoint.split("/")` esperando
 * o formato `PJSIP/<nome>`. O trunk cadastrado em Configurações › Trunk SIP
 * grava só o nome da seção (`org-<uuid>-trunk-endpoint`, migration 0349 — SEM
 * tecnologia): o split devolvia tech = nome inteiro e endpointName undefined,
 * e o destino virava `org-.../<número>@undefined` — o Asterisk recusava e a
 * ligação de saída morria antes do provedor, com o trunk ativo e cadastrado.
 *
 * Os dois formatos que o `troncoDaOrganizacao` devolve:
 *  - o nome puro do tronco salvo pela organização (sem tecnologia);
 *  - o valor do env antigo `VOIP_TRUNK_ENDPOINT=PJSIP/<endpoint>` (com tecnologia).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TRONCO_SALVO = `org-${ORG}-trunk-endpoint`;
const CANAL = "11111111-1111-4111-8111-111111111111";

describe("originateCall — destino montado a partir do tronco", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("tronco salvo pela tela (sem tecnologia): destino PJSIP/<número>@<tronco>", async () => {
    vi.stubEnv("ARI_URL", "http://asterisk:8088");
    vi.stubEnv("ARI_USERNAME", "ari");
    vi.stubEnv("ARI_PASSWORD", "secret");
    const fetchFalso = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchFalso);

    const { originateCall } = await import("@/lib/voip/ariClient");
    await originateCall({ toNumber: "+5551999998888", trunkEndpoint: TRONCO_SALVO, channelId: CANAL });

    const [url, init] = fetchFalso.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://asterisk:8088/ari/channels");
    expect(JSON.parse(String(init.body)).endpoint).toBe(`PJSIP/5551999998888@${TRONCO_SALVO}`);
  });

  it("env da instalação (PJSIP/<endpoint>): destino igual ao de hoje", async () => {
    vi.stubEnv("ARI_URL", "http://asterisk:8088");
    vi.stubEnv("ARI_USERNAME", "ari");
    vi.stubEnv("ARI_PASSWORD", "secret");
    const fetchFalso = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchFalso);

    const { originateCall } = await import("@/lib/voip/ariClient");
    await originateCall({
      toNumber: "+5551999998888",
      trunkEndpoint: "PJSIP/trunk-da-instalacao",
      channelId: CANAL,
    });

    const [, init] = fetchFalso.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).endpoint).toBe("PJSIP/5551999998888@trunk-da-instalacao");
  });
});
