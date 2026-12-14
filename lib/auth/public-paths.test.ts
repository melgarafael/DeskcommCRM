/**
 * PUBLIC_PATHS decide quem atravessa o proxy sem sessão em toda a aplicação
 * (`proxy.ts`). Sem teste, uma âncora `$` trocada por prefixo, ou uma entrada
 * larga demais, some em silêncio do CI — foi exatamente o bug achado provando
 * a Task 6 (heartbeat do agente bloqueado por faltar aqui).
 */
import { describe, it, expect } from "vitest";

import { isPublicPath } from "@/lib/auth/public-paths";

describe("isPublicPath", () => {
  it("libera o heartbeat do agente do host (bearer, sem cookie)", () => {
    expect(isPublicPath("/api/v1/system/agent")).toBe(true);
  });

  it("libera o tick do relógio Hobby (bearer, sem cookie)", () => {
    expect(isPublicPath("/api/v1/system/relogio/tick")).toBe(true);
    expect(isPublicPath("/api/v1/system/relogio")).toBe(false);
    expect(isPublicPath("/api/v1/system/relogio/tick/extra")).toBe(false);
  });

  it("a âncora `$` impede que um sub-path passe de carona", () => {
    expect(isPublicPath("/api/v1/system/agent/qualquer")).toBe(false);
  });

  it("não libera a rota de pedido de atualização (exige sessão do dono)", () => {
    expect(isPublicPath("/api/v1/system/update")).toBe(false);
  });

  it("não libera a rota de estado da versão (exige sessão)", () => {
    expect(isPublicPath("/api/v1/system/version")).toBe(false);
  });

  /**
   * Os documentos legais são linkados do checkbox OBRIGATÓRIO da primeira tela
   * do produto (`/onboarding/welcome`). Fora daqui, `proxy.ts` manda o visitante
   * para `/login?next=/legal/terms` — e um aceite de termos que só se lê depois
   * de ter conta é um aceite que ninguém pode conferir antes de aceitar.
   */
  it("libera os documentos legais — o aceite acontece antes de existir conta", () => {
    expect(isPublicPath("/legal/terms")).toBe(true);
    expect(isPublicPath("/legal/privacy")).toBe(true);
  });

  it("e só esses dois: /legal não é um portão aberto", () => {
    // Entrada larga aqui é furo de auth em toda a aplicação, não só nesta tela.
    expect(isPublicPath("/legal")).toBe(false);
    expect(isPublicPath("/legal/terms/interno")).toBe(false);
    expect(isPublicPath("/legal/qualquer-outra")).toBe(false);
  });

  /**
   * `PATCH /api/v1/leads/[id]` aceita Bearer (auth-dual, monitoramento
   * processual). O que este bloco prova é a forma exata do segmento: UUID, não
   * `[^/]+` — `/api/v1/leads/` tem irmãos LITERAIS no mesmo nível. Desde a
   * Spec 33 (fatia 4) os que aceitam token têm porta PRÓPRIA, exata; um padrão
   * largo daria carona a quem segue só de sessão (`[id]/conversion/retry`).
   */
  it("libera PATCH /api/v1/leads/[id] (bearer, forma de UUID)", () => {
    expect(isPublicPath("/api/v1/leads/11111111-1111-4111-8111-111111111111")).toBe(true);
  });

  it("os irmãos literais de /api/v1/leads/ que ainda ganham porta (bulk, import, proposals, reactivations)", () => {
    expect(isPublicPath("/api/v1/leads/bulk")).toBe(true);
    expect(isPublicPath("/api/v1/leads/import")).toBe(true);
    expect(isPublicPath("/api/v1/leads/proposals")).toBe(true);
    expect(isPublicPath("/api/v1/leads/reactivations")).toBe(true);
  });

  it("o irmão literal at-risk ganhou porta (Spec 33, R2), só o caminho exato", () => {
    expect(isPublicPath("/api/v1/leads/at-risk")).toBe(true);
    expect(isPublicPath("/api/v1/leads/at-risk/x")).toBe(false);
  });

  it("sub-paths de lead que ganharam porta (clone, …)", () => {
    // Spec 33 (R2): a rota passou a aceitar token
    expect(isPublicPath("/api/v1/leads/11111111-1111-4111-8111-111111111111/clone")).toBe(true);
    // sub-path desconhecido sob [id] não ganha porta
    expect(isPublicPath("/api/v1/leads/11111111-1111-4111-8111-111111111111/x")).toBe(false);
    // o irmão que segue só de sessão não ganha porta
    expect(isPublicPath("/api/v1/leads/11111111-1111-4111-8111-111111111111/conversion/retry")).toBe(false);
  });

  /**
   * `GET /api/v1/contacts/{id}/avatar` aceita Bearer (auth-dual, #3420) — mas
   * só o avatar. Os mesmos cuidados do bloco de `/api/v1/leads/` acima: forma
   * de UUID no id e âncora `$`, porque `/api/v1/contacts/` tem irmãos LITERAIS
   * (`bulk`, `duplicates`, `export`, `import`, `merge`) e nenhum deles com
   * suporte a Bearer.
   */
  it("libera só o avatar do contato (bearer, forma de UUID, âncora $)", () => {
    const contato = "11111111-1111-4111-8111-111111111111";
    expect(isPublicPath(`/api/v1/contacts/${contato}/avatar`)).toBe(true);
    expect(isPublicPath(`/api/v1/contacts/${contato}/avatar/extra`)).toBe(false);
    expect(isPublicPath("/api/v1/contacts/qualquer-id/avatar")).toBe(false);
    // Spec 33 (R2): a rota passou a aceitar token
    expect(isPublicPath(`/api/v1/contacts/${contato}/person`)).toBe(true);
    expect(isPublicPath("/api/v1/contacts/bulk/avatar")).toBe(false);
  });

  it("libera somente as portas de routers que autenticam sessão ou Bearer no handler", () => {
    const router = "11111111-1111-4111-8111-111111111111";
    expect(isPublicPath("/api/v1/ai/routers")).toBe(true);
    expect(isPublicPath(`/api/v1/ai/routers/${router}`)).toBe(true);
    expect(isPublicPath(`/api/v1/ai/routers/${router}/members`)).toBe(true);
    expect(isPublicPath(`/api/v1/ai/routers/${router}/test`)).toBe(true);
  });

  it("não dá carona a ids inválidos nem a sub-paths futuros de routers", () => {
    const router = "11111111-1111-4111-8111-111111111111";
    expect(isPublicPath("/api/v1/ai/routers/qualquer")).toBe(false);
    expect(isPublicPath(`/api/v1/ai/routers/${router}/members/extra`)).toBe(false);
    expect(isPublicPath(`/api/v1/ai/routers/${router}/test/extra`)).toBe(false);
    expect(isPublicPath(`/api/v1/ai/routers/${router}/publish`)).toBe(false);
  });

  /**
   * `/account-suspended` NÃO é mais rota pública (issue #2016). Quem cai nela
   * vem do redirect do layout de `/app` quando a organização está suspensa —
   * já com sessão. Ser pública fazia o `proxy` sair ANTES do `getUser()`, que é
   * quem renova o cookie da sessão; e o refresh que a própria página tenta no
   * Server Component é ignorado (`lib/supabase/server.ts`: `setAll` é no-op em
   * Server Component). Resultado: sessão que expira com a pessoa nessa tela não
   * é renovada e ela cai deslogada. Fora da lista, o `proxy` revalida e
   * renova a sessão como em qualquer outra rota da árvore logada.
   */
  it("libera a ponte da volta do provedor de pagamento, e nenhum sub-path dela", () => {
    expect(isPublicPath("/cobranca/volta")).toBe(true);
    expect(isPublicPath("/cobranca/volta/x")).toBe(false);
    expect(isPublicPath("/cobranca")).toBe(false);
  });

  it("NÃO libera /account-suspended — o proxy precisa renovar a sessão nela", () => {
    expect(isPublicPath("/account-suspended")).toBe(false);
  });

  it("e não libera nenhum sub-path dela de carona", () => {
    expect(isPublicPath("/account-suspended/qualquer")).toBe(false);
  });

  /**
   * O chat no site (spec 36, F1): o visitante não tem sessão. As duas POST que ele
   * chama passam pelo proxy sem cookie; a autoridade mora dentro de cada rota (a
   * chave pública e o token de visitante). Âncora `$`: nenhum sub-path nasce público.
   */
  it("libera as duas POST públicas do chat no site, e nenhum sub-path delas", () => {
    expect(isPublicPath("/api/v1/webchat/sessao")).toBe(true);
    expect(isPublicPath("/api/v1/webchat/mensagens")).toBe(true);
    expect(isPublicPath("/api/v1/webchat/sessao/qualquer")).toBe(false);
    expect(isPublicPath("/api/v1/webchat/mensagens/qualquer")).toBe(false);
    expect(isPublicPath("/api/v1/webchat")).toBe(false);
  });

  it("libera a abertura pelo botão do chat no site, sem sub-path", () => {
    expect(isPublicPath("/api/v1/webchat/abertura")).toBe(true);
    expect(isPublicPath("/api/v1/webchat/abertura/qualquer")).toBe(false);
  });

  it("libera o histórico do visitante, sem sub-path", () => {
    expect(isPublicPath("/api/v1/webchat/historico")).toBe(true);
    expect(isPublicPath("/api/v1/webchat/historico/qualquer")).toBe(false);
    expect(isPublicPath("/api/v1/webchat/historico/11111111-1111-4111-8111-111111111111")).toBe(false);
  });

  it("libera a aparência da bolha só com a chave pública na forma certa, sem sub-path", () => {
    expect(isPublicPath("/api/v1/webchat/bolha/wck_abc")).toBe(true);
    expect(isPublicPath("/api/v1/webchat/bolha")).toBe(false);
    expect(isPublicPath("/api/v1/webchat/bolha/")).toBe(false);
    expect(isPublicPath("/api/v1/webchat/bolha/outra")).toBe(false);
    expect(isPublicPath("/api/v1/webchat/bolha/wck_abc/x")).toBe(false);
  });

  it("libera as fontes da janela do chat (woff2 e licença), e nada mais daquela pasta", () => {
    expect(isPublicPath("/webchat-fontes/sora-100-800-latin.woff2")).toBe(true);
    expect(isPublicPath("/webchat-fontes/inter-100-900-latin.woff2")).toBe(true);
    expect(isPublicPath("/webchat-fontes/OFL.txt")).toBe(true);
    expect(isPublicPath("/webchat-fontes")).toBe(false);
    expect(isPublicPath("/webchat-fontes/")).toBe(false);
    expect(isPublicPath("/webchat-fontes/README.md")).toBe(false);
    expect(isPublicPath("/webchat-fontes/sub/sora.woff2")).toBe(false);
    expect(isPublicPath("/webchat-fontes/../app/x.woff2")).toBe(false);
  });

  /**
   * A janela do chat (spec 36, F2): o visitante abre `/chat/<chave>` sem sessão. A chave pública é a
   * única coisa que a URL leva; a autoridade mora na rota. Âncora `$`: nenhum sub-path nasce público.
   */
  it("libera a janela do chat pela chave pública, e nenhum sub-path dela", () => {
    expect(isPublicPath("/chat/wck_abc")).toBe(true);
    expect(isPublicPath("/chat")).toBe(false);
    expect(isPublicPath("/chat/")).toBe(false);
    expect(isPublicPath("/chat/wck_abc/x")).toBe(false);
    expect(isPublicPath("/chat/outra")).toBe(false);
  });

  /**
   * A GET de eventos do chat no site (spec 36, F1): o visitante também não tem sessão. O token
   * vai no cabeçalho, e a autoridade mora na rota. Âncora `$`: nenhum sub-path nasce público.
   */
  it("libera a GET de eventos do chat no site, e nenhum sub-path dela", () => {
    expect(isPublicPath("/api/v1/webchat/eventos")).toBe(true);
    expect(isPublicPath("/api/v1/webchat/eventos/qualquer")).toBe(false);
  });

  /**
   * A busca do token do módulo `connected` (spec 33, F2) é chamada pelo servidor do módulo, sem cookie.
   * Entra SÓ o caminho exato: `/api/v1/extensions/` tem irmãos de sessão (girar segredo, instalar,
   * operações) que não podem nascer públicos de carona.
   */
  it("libera a busca do token do módulo, e só o caminho exato", () => {
    expect(isPublicPath("/api/v1/extensions/token")).toBe(true);
    expect(isPublicPath("/api/v1/extensions/token/x")).toBe(false);
    expect(isPublicPath("/api/v1/extensions/token/")).toBe(false);
    expect(isPublicPath("/api/v1/extensions/tokens")).toBe(false);
    expect(isPublicPath("/api/v1/extensions")).toBe(false);
    expect(isPublicPath("/api/v1/extensions/11111111-1111-4111-8111-111111111111/segredo")).toBe(false);
  });

  it("libera a leitura de eventos do módulo, e só o caminho exato", () => {
    expect(isPublicPath("/api/v1/extensions/events")).toBe(true);
    expect(isPublicPath("/api/v1/extensions/events/x")).toBe(false);
    expect(isPublicPath("/api/v1/extensions/events/")).toBe(false);
    expect(isPublicPath("/api/v1/extensions/event")).toBe(false);
    expect(isPublicPath("/api/v1/extensions/eventsx")).toBe(false);
  });
});
