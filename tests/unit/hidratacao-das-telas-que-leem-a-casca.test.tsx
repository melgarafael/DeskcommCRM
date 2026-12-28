/**
 * AS TELAS QUE LEEM UMA CONSULTA DA CASCA HIDRATAM SEM DIVERGIR.
 *
 * A casca (`app/app/layout.tsx`) busca canais, avisos, casos, versão e tarefas
 * antes de a página hidratar. Quando a resposta chegava primeiro, a página lia o
 * cache cheio no render da hidratação e montava outra árvore que a do HTML do
 * servidor — React #418, três vezes no mesmo dia (#6555, #6697, #6743), cada
 * vez numa tela que não sabia que precisava da marca `useDepoisDeMontar`.
 *
 * Aqui as telas e os hooks são os de PRODUÇÃO — sem dublê de hook, porque a
 * marca agora mora DENTRO do hook (`useConsultaDepoisDeMontar`). Só o
 * transporte é dublado, para nenhuma busca sair do teste. Cada caso: SSR com o
 * cache vazio, hidratação com o cache já cheio (a janela do #418), e depois o
 * dado tem de APARECER — a marca não pode esconder a lista para sempre.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { hidratarComCacheCheio } from "@/tests/helpers/hidratar-com-cache";

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: () => new Promise(() => {}),
    post: () => new Promise(() => {}),
    patch: () => new Promise(() => {}),
  },
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useLocaleDeData: () => undefined }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  usePermission: () => true,
  useAuth: () => ({ activeOrg: { orgId: "org-1", role: "admin" } }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => null,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  usePathname: () => "/app",
}));

import { CaseList } from "@/app/app/ai/cases/_components/CaseList";
import { AgentInboxList } from "@/app/app/ai/inbox/_components/AgentInboxList";
import { SeletorDeNumero } from "@/app/app/hotelaria/hoteis/_components/SeletorDeNumero";
import { UpdatePanel } from "@/app/app/settings/atualizacao/_components/UpdatePanel";

let desmontar: (() => void) | undefined;
afterEach(() => {
  desmontar?.();
  desmontar = undefined;
  document.body.innerHTML = "";
});

const AGORA = new Date().toISOString();

describe("telas que leem uma consulta da casca › hidratam sem divergir", () => {
  it("Casos: a lista que chega antes da hidratação não força o React a refazer a árvore", async () => {
    const r = await hidratarComCacheCheio(
      () => <CaseList />,
      (cache) =>
        cache.setQueryData(["ai-cases", "open"], {
          open_count: 1,
          cases: [
            {
              id: "caso-1",
              title: "Cliente pediu desconto",
              status: "awaiting_human",
              opened_at: AGORA,
              contact_name: "Ana",
            },
          ],
        }),
    );
    desmontar = r.desmontar;
    expect(r.erros, "o React teve de recuperar a árvore: a lista de casos divergiu do HTML").toEqual([]);
    expect(r.container.textContent, "o caso não apareceu depois de montar").toContain("Cliente pediu desconto");
  });

  it("Central de avisos: o aviso que chega antes da hidratação não força o React a refazer a árvore", async () => {
    const r = await hidratarComCacheCheio(
      () => <AgentInboxList canResolve />,
      (cache) =>
        cache.setQueryData(["agent-inbox", "open"], {
          open_count: 1,
          items: [
            {
              id: "aviso-1",
              kind: "handoff",
              severity: "warn",
              title: "Atendimento aguardando",
              body: null,
              ref_kind: "conversation",
              ref_id: "c1",
              status: "open",
              created_at: AGORA,
              destination: { estado: "disponivel", href: "/app/inbox/c1", rotulo: "Abrir conversa" },
            },
          ],
        }),
    );
    desmontar = r.desmontar;
    expect(r.erros, "o React teve de recuperar a árvore: a Central divergiu do HTML").toEqual([]);
    expect(r.container.textContent, "o aviso não apareceu depois de montar").toContain("Atendimento aguardando");
  });

  it("Hotelaria: os números que chegam antes da hidratação não trocam o texto do seletor", async () => {
    const r = await hidratarComCacheCheio(
      () => <SeletorDeNumero valor={null} onChange={() => {}} />,
      (cache) =>
        cache.setQueryData(["channel-sessions"], {
          data: [{ id: "n1", display_name: "Recepção", phone_number: null, waha_session_name: "s1", status: "WORKING" }],
        }),
    );
    desmontar = r.desmontar;
    expect(r.erros, "o React teve de recuperar a árvore: o seletor de número divergiu do HTML").toEqual([]);
    expect(r.container.textContent, "o seletor seguiu dizendo que carrega depois de montar").not.toContain(
      "Carregando…",
    );
  });

  it("Atualização: a versão que chega antes da hidratação não força o React a refazer a árvore", async () => {
    const r = await hidratarComCacheCheio(
      () => <UpdatePanel />,
      (cache) =>
        cache.setQueryData(["system-version"], { current_version: "1.164.0", is_owner: false }),
    );
    desmontar = r.desmontar;
    expect(r.erros, "o React teve de recuperar a árvore: o painel de atualização divergiu do HTML").toEqual([]);
    expect(r.container.textContent, "a versão não apareceu depois de montar").toContain("1.164.0");
  });
});
