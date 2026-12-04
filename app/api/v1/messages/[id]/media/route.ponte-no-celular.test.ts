// @vitest-environment node
/**
 * #5466 — o PDF do Inbox no CELULAR abre, em vez de 401 `unauthenticated`.
 *
 * ─── O defeito medido ────────────────────────────────────────────────────────
 *
 * O cartão de documento abre a mídia numa aba nova
 * (`components/inbox/media/DocumentCard.tsx:62`) GET
 * `/api/v1/messages/{id}/media`. No app instalado no Android essa aba é um
 * Custom Tab — navegação "de fora". Sob `SameSite=Strict`
 * (`lib/supabase/browser.ts`) o navegador RETÉM o cookie de sessão, e a rota
 * devolvia o JSON de 401: a aba escura. No computador a aba é iniciada pelo
 * nosso documento (same-site), o cookie viaja, e o PDF abre.
 *
 * MEDIDO: o `proxy.ts` NÃO barra este caminho — ele está em
 * `PUBLIC_PATHS`/`PORTAS_DE_TOKEN` por causa do Bearer `dsk_…` e o proxy
 * devolve `next()`. Quem respondia 401 era a própria rota, no ramo da sessão.
 * Por isso o conserto mora na ROTA, e não no proxy.
 *
 * ─── O conserto, e o que ele NÃO faz ────────────────────────────────────────
 *
 * Sem sessão E navegação de topo de fora, a rota devolve a mesma PONTE das
 * telas (`lib/auth/ponte-de-volta.ts`): um documento nosso (200) cujo
 * `location.replace` refaz a MESMA URL same-origin — aí o cookie viaja e a
 * rota decide com a sessão e a RLS de sempre. O documento não carrega mídia.
 *
 * `SameSite` NÃO é afrouxado e nenhuma permissão é concedida: a volta
 * same-origin sem sessão continua 401, `fetch`/`cors` de fora continua 401, e
 * conversa de outra organização continua 404 sem tocar no Storage.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const MENSAGEM = "55555555-5555-4555-8555-555555555555";
const ORG_DA_PESSOA = "22222222-2222-4222-8222-222222222222";
const ORG_ALHEIA = "99999999-9999-4999-8999-999999999999";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const ROTA = `/api/v1/messages/${MENSAGEM}/media`;

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ orgAtivaDaApi: vi.fn() }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({ nome: "CRM" }) }));

import { orgAtivaDaApi } from "@/lib/auth/require-role";
import { loadAuthUser } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { GET } from "./route";

const PARAMS = { params: Promise.resolve({ id: MENSAGEM }) };

function semSessao() {
  vi.mocked(createClient).mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  } as never);
}

/** A aba nova do celular: navegação de topo, sem cookie, iniciada fora. */
function navegar(
  iniciador: "none" | "cross-site" | "same-origin",
  modo: "navigate" | "cors" = "navigate",
  consulta = "",
): NextRequest {
  return new NextRequest(`https://crm.exemplo${ROTA}${consulta}`, {
    headers: { "sec-fetch-mode": modo, "sec-fetch-site": iniciador },
  });
}

describe("#5466 — o PDF do Inbox no celular", () => {
  beforeEach(semSessao);

  it("[DISCRIMINA] aba nova de fora (sem cookie): ponte para a MESMA rota, não 401 JSON", async () => {
    const res = await GET(navegar("none"), PARAMS);

    // Antes do conserto: 401 application/json `unauthenticated` — a aba escura.
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).not.toContain("unauthenticated");
    expect(html).toContain(`window.location.replace("${ROTA}")`);
    // O documento da ponte não carrega mídia nem URL assinada: é só o desvio.
    expect(html).not.toContain("token=");
    expect(html).not.toContain("whatsapp-media");
  });

  it("link de outro site (cross-site) também volta pela ponte", async () => {
    const res = await GET(navegar("cross-site"), PARAMS);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(`window.location.replace("${ROTA}")`);
  });

  it("o download (`?baixar=1`) volta pela ponte com a query inteira", async () => {
    const res = await GET(navegar("none", "navigate", "?baixar=1"), PARAMS);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(`window.location.replace("${ROTA}?baixar=1")`);
  });

  it("a volta da ponte é SAME-ORIGIN e sem sessão: 401 JSON — a sessão continua exigida", async () => {
    const res = await GET(navegar("same-origin"), PARAMS);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: "unauthenticated", message: "Auth required." },
    });
  });

  it("fetch de fora (não é navegação): 401 JSON — a ponte não serve bytes a script", async () => {
    const res = await GET(navegar("cross-site", "cors"), PARAMS);
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/json");
  });
});

describe("#5466 — documento de conversa alheia continua negado", () => {
  beforeEach(() => {
    vi.mocked(createAdminClient).mockReturnValue({
      storage: {
        from: () => ({ createSignedUrl: vi.fn(async () => ({ data: null, error: null })) }),
      },
    } as never);
    // Sessão da pessoa: org A. A mensagem pedida é da org B — o filtro explícito
    // de `organization_id` (e a RLS, em produção) não devolve a linha.
    vi.mocked(createClient).mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }) },
      from: () => {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: null, error: null }),
        };
        return q;
      },
    } as never);
    vi.mocked(loadAuthUser).mockResolvedValue({ id: USER_ID, idioma: "pt-BR" } as never);
    vi.mocked(orgAtivaDaApi).mockResolvedValue({
      ok: true,
      org: { orgId: ORG_DA_PESSOA, name: "Org", role: "agent" },
    } as never);
  });

  it("mesmo COM sessão, conversa de outra organização: 404 e nada é assinado", async () => {
    const res = await GET(
      new NextRequest(`http://localhost${ROTA}?baixar=1`),
      { params: Promise.resolve({ id: MENSAGEM }) },
    );

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
    // Nem o client admin é construído: nada da outra org chega ao Storage.
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(ORG_ALHEIA).not.toBe(ORG_DA_PESSOA);
  });
});
