import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Remove um par de aspas (simples ou duplas) que envolva o valor inteiro —
 * mesma convenção que `hostgator-setup-kit/install.sh` grava no `.env` de
 * TODA instalação self-host (`NEXT_PUBLIC_APP_URL="https://${DOMAIN}"`).
 * Sem isto, um self-hoster que rode `pnpm test:unit` na própria VPS antes de
 * atualizar vê a suíte inteira falhar com "Variáveis de ambiente inválidas"
 * (a URL vira `"https://…"` — aspas incluídas — e falha a validação Zod de
 * `lib/env.ts`), mesmo com o `.env` real e correto. `.env.example` (o
 * convívio local, sem instalador) não usa aspas — por isso o bug nunca
 * apareceu em desenvolvimento, só em VPS instalada pelo kit.
 */
function stripQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

// Load .env and .env.local before importing any app code that validates env vars
for (const envFile of [".env", ".env.local"]) {
  try {
    const path = resolve(process.cwd(), envFile);
    const content = readFileSync(path, "utf-8");
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const [key, ...rest] = trimmed.split("=");
      if (key && !process.env[key]) {
        process.env[key] = stripQuotes(rest.join("=").trim());
      }
    }
  } catch {
    // File doesn't exist, skip
  }
}

/**
 * Placeholders para as vars que `lib/env.ts` exige na IMPORTAÇÃO.
 *
 * Sem isto, qualquer arquivo de teste que importe (mesmo transitivamente) um
 * módulo que toque `@/lib/env` **não carrega** onde não há `.env` — e o CI é
 * exatamente esse lugar. O sintoma é cruel: some o arquivo inteiro em vez de
 * falhar um teste, então a contagem cai e ninguém vê que a cobertura evaporou.
 * Foi o que aconteceu no PR #58: 4 arquivos com 0 testes rodados, e o número
 * verde de 1322 escondendo que 3 deles eram novos.
 *
 * É o mesmo remédio que `lib/env.ts:155` já aplica na fase de build da imagem
 * ("semeia placeholders pras vars que faltam e revalida"), aqui restrito ao
 * setup de teste — a lógica de produção não é tocada.
 *
 * `??=` de propósito: valor real de `.env`/`.env.local` SEMPRE vence, então
 * localmente nada muda. E o host `.invalid` é reservado por RFC 2606: se algum
 * teste tentar usar isto como URL de verdade, a chamada falha alto em vez de
 * bater em algum lugar existente.
 */
const URL_DO_PLACEHOLDER = "https://test-placeholder.invalid";
const PLACEHOLDERS: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: URL_DO_PLACEHOLDER,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-placeholder-anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "test-placeholder-service-role-key",
};
for (const [chave, valor] of Object.entries(PLACEHOLDERS)) {
  process.env[chave] ??= valor;
}

/**
 * O placeholder falha NA HORA — sem perguntar ao DNS.
 *
 * "Falha alto" (acima) valia para o resultado, não para o RELÓGIO: `.invalid`
 * reprova, mas só quando o resolvedor responde, e isso é tempo de rede. Quem
 * chega aqui por um caminho fire-and-forget — `void audit(...)` nos handlers —
 * não é esperado por teste nenhum: o arquivo termina, e o `console.error` do
 * `reportAuditFailure` (lib/audit/index.ts) cai depois, às vezes BEM na hora em
 * que o vitest fecha o canal do worker. Aí a suíte inteira reprova com todos os
 * arquivos verdes:
 *
 *     EnvironmentTeardownError: [vitest-worker]: Closing rpc while
 *     "onUserConsoleLog" was pending
 *     This error originated in "tests/unit/desfecho-de-agenda-e-sobre-o-passado.test.ts"
 *
 * Medido de 15 a 22/09/2026: 10 runs vermelhos assim, em 8 PRs e 2 pushes da
 * `main` (ex.: runs 35111447270, 35165421158), sempre no FIM da suíte unitária —
 * o `verify` que "falha depois de 10 min" sem teste nenhum vermelho.
 *
 * Recusar aqui, sem rede, é a mesma resposta que o DNS daria (`TypeError: fetch
 * failed`), só que decidida no mesmo tique: o trabalho solto termina enquanto o
 * teste que o disparou ainda está vivo, e não sobra nada em voo no teardown.
 * Só o host do placeholder é recusado; com `.env` de verdade ele nem é usado.
 */
const HOST_DO_PLACEHOLDER = new URL(URL_DO_PLACEHOLDER).host;
const fetchDoAmbiente = globalThis.fetch;
globalThis.fetch = async (entrada, init) => {
  const url = entrada instanceof Request ? entrada.url : String(entrada);
  if (URL.canParse(url) && new URL(url).host === HOST_DO_PLACEHOLDER) {
    // PostgREST retries network errors after 1, 2 and 4 seconds. This host
    // is deliberately blocked, so mark the failure as a canceled request.
    const blocked = new TypeError("fetch failed", {
      cause: new Error(
        `${HOST_DO_PLACEHOLDER} is the unit test placeholder (tests/setup/vitest.setup.ts). No request was sent.`,
      ),
    });
    throw Object.assign(blocked, { code: "ABORT_ERR" });
  }
  return fetchDoAmbiente(entrada, init);
};

import "@testing-library/jest-dom/vitest";

// Node 25+ expõe `localStorage`/`sessionStorage` nativos que não servem sem
// `--localstorage-file` (no 26.8 valem `undefined`; no 25.4 são um objeto sem `.clear`),
// e o jsdom não os sobrescreve: `localStorage.clear()` quebrava ~100 testes. A guarda
// testa a capacidade, não o tipo, para cobrir os dois. Quando o global nativo não serve,
// devolve o storage do jsdom do arquivo. Em Node 22 o global já é o do jsdom e este
// bloco não faz nada.
const jsdomDoArquivo = (globalThis as { jsdom?: { window: Window } }).jsdom;
if (jsdomDoArquivo) {
  for (const nome of ["localStorage", "sessionStorage"] as const) {
    if (typeof globalThis[nome]?.clear !== "function") {
      Object.defineProperty(globalThis, nome, {
        configurable: true,
        get: () => jsdomDoArquivo.window[nome],
      });
    }
  }
}

// jsdom não implementa ResizeObserver; Radix (ex.: Switch) usa em layout effects.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

/**
 * O timer que o Radix deixa para trás não pode disparar em outro jsdom.
 *
 * Ao desmontar, o `FocusScope` do Radix (Dialog, Popover, Sheet…) agenda um
 * `setTimeout(0)` que faz `new CustomEvent(...)` e `container.dispatchEvent`.
 * Quando o componente é desmontado pela limpeza do ÚLTIMO teste de um arquivo,
 * esse timer pode disparar depois que o ambiente jsdom do arquivo já foi
 * desfeito: o evento nasce de outro `window` e o jsdom recusa com
 * "Failed to execute 'dispatchEvent' on 'EventTarget': parameter 1 is not of
 * type 'Event'". O vitest conta isso como erro não tratado e reprova a suíte
 * com todos os arquivos verdes — medido no `verify` do #1163 (run
 * 35336406831), atribuído a `composer-colar-imagem.test.tsx`, e intermitente
 * porque depende do relógio do runner.
 *
 * O conserto é dar ao timer a vez de rodar ENQUANTO o jsdom do arquivo existe:
 * desmonta explicitamente e espera um tique de macrotarefa. Com relógio falso
 * ligado não há o que esperar (o timer também é falso) — e esperar um
 * `setTimeout` falso travaria o hook até o teto do teste.
 *
 * A LEITURA QUE A TELA DEIXOU PARA TRÁS TAMBÉM NÃO PASSA DO CASO. Tela
 * renderizada sem dublê de rede faz leitura real, que falha, e o `apiClient`
 * repete com espera de ~200 ms e ~400 ms — e cada repetição escreve
 * `request_retried`. Desmontar não cancela (a leitura não repassa `signal`),
 * então a última linha às vezes cai com o worker fechando:
 * `EnvironmentTeardownError: Closing rpc while "onUserConsoleLog" was pending`,
 * com todos os testes verdes (medido em 20/11/2026: 7 jobs `verify-parte` em
 * 6 runs, origem em cinco arquivos de tela diferentes). Com a tela já
 * desmontada ninguém espera essas respostas: cancelar aqui encerra a cadeia
 * pelo mesmo caminho do `signal`, e o tique abaixo deixa a rejeição assentar
 * dentro do caso.
 */
if (typeof document !== "undefined") {
  const { afterEach, vi } = await import("vitest");
  const { cleanup } = await import("@testing-library/react");
  const { cancelarRequisicoesEmVoo } = await import("@/lib/api/requisicoes-em-voo");
  afterEach(async () => {
    cleanup();
    cancelarRequisicoesEmVoo("o caso de teste terminou (tests/setup/vitest.setup.ts)");
    if (vi.isFakeTimers()) return;
    await new Promise((resolver) => setTimeout(resolver, 0));
  });
}

/**
 * `URL.createObjectURL` no ambiente jsdom do vitest — melgarafael/DeskcommCRM#1745.
 *
 * O `createObjectURL` que o vitest instala no ambiente jsdom passa por
 * `makeCompatBlob`, que lê o interno do Blob do jsdom pelo primeiro símbolo
 * próprio da instância. Desde o jsdom 30.1 esse interno é o campo privado
 * `#impl`, o símbolo não existe mais e a chamada estoura
 * `Cannot read properties of undefined (reading '_buffer')` — em
 * `URL.createObjectURL(file)` (AttachmentPreviewDialog) e na conversão de um
 * `FormData` com `File` no corpo de um `NextRequest`. Upstream:
 * vitest-dev/vitest#11336; medido aqui: nenhuma release da linha 4 conserta
 * (4.1.11, a mais nova, ainda quebra).
 *
 * A sonda é por CAPACIDADE, não por versão: tenta mesmo usar o duviê do
 * vitest. Se ele funciona (jsdom 30.0.x, ou o vitest consertar o #11336), o
 * original fica intocado; se estoura, instala um duviê próprio — o objectUrl
 * só alimenta `src` de `<img>`/`<video>` dentro do teste, o jsdom nunca teve
 * blob URL de verdade, e o `revokeObjectURL` vira no-op. O caminho contrário
 * (continuar dependendo do interno do jsdom) também é internals —
 * `implForWrapper` — só que dentro do nosso código.
 */
const criarObjectURL = URL.createObjectURL;
if (typeof criarObjectURL === "function") {
  let funciona = true;
  try {
    const urlDeProva = criarObjectURL(new Blob(["prova"], { type: "text/plain" }));
    URL.revokeObjectURL?.(urlDeProva);
  } catch {
    funciona = false;
  }
  if (!funciona) {
    let sequencia = 0;
    URL.createObjectURL = () => `blob:jsdom-test/${++sequencia}`;
    URL.revokeObjectURL = () => {};
  }
}

/**
 * O CACHE CURTO DE AUTORIZAÇÃO (#3696) É DO PROCESSO, NÃO DA REQUISIÇÃO.
 *
 * `lib/auth/cache-curto.ts` reaproveita o snapshot de permissões entre
 * requisições por 30 s. Num arquivo de teste, "requisição" não existe: todos os
 * casos do mesmo arquivo rodam no mesmo módulo, e o segundo caso herdaria o
 * snapshot do primeiro — verde ou vermelho por ordem de execução, que é a pior
 * forma de um teste mentir.
 *
 * Limpar entre casos, num lugar só, é o que mantém cada teste dono do seu
 * estado. Quem testa o CACHE (o comportamento de reaproveitar) semeia e espera
 * dentro do próprio caso, como sempre.
 */
const { beforeEach } = await import("vitest");
const { esquecerTudo } = await import("@/lib/auth/cache-curto");
beforeEach(() => {
  esquecerTudo();
});
