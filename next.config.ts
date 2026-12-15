import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { MAX_MEDIA_BYTES } from "./lib/messaging/media/types";

/**
 * CSP de OBSERVAÇÃO (#5210): viaja em `Content-Security-Policy-Report-Only`, que
 * o navegador registra e NÃO aplica — nenhuma tela quebra por causa dela.
 *
 * O conteúdo é a política ALVO, sem escapes (`unsafe-inline`/`unsafe-eval` fora):
 * é assim que ela mede o que falta para virar ENFORCE. Cada violação que aparece
 * no console é uma resposta concreta a uma das perguntas abertas:
 *  - `script-src 'self'`: quanto script inline o Next injeta (bootstrap/hidratação)
 *    e quais hosts externos são chamados — é o que decide se dá para ir a nonce.
 *  - `style-src 'self'`: quantos `style=` inline o app usa (o editor de fluxo e o
 *    composer são os suspeitos).
 *  - `connect-src 'self'`: quais origens o app abre de fato (Supabase REST/Realtime
 *    por wss, túnel do Sentry) — a lista sai daqui, não de chute.
 *  - `img-src 'self' data: blob:`: quais hosts de imagem existem além do Storage.
 *
 * `frame-ancestors` NÃO entra aqui de propósito: quem manda no enquadramento é o
 * ENFORCE (abaixo), e o /chat libera origens por conexão na própria rota.
 *
 * Hoje as violações só aparecem no console do navegador (não há coletor). O passo
 * seguinte — endpoint de relatório + `report-to` — está proposto no PR do #5210.
 */
const CSP_EM_OBSERVACAO = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join("; ");

/** Performance budget (EPIC-12 §S-12.05):
 *  - LCP < 2.5s p75
 *  - CLS < 0.1 p75
 *  - INP < 200ms p75
 *  - Initial bundle /app/inbox < 250KB gzipped
 */
const nextConfig: NextConfig = {
  // Self-host: gera .next/standalone pro container Docker (node server.js) — é
  // o que o estágio `runner` do Dockerfile copia, então é o modo de build deste
  // repositório. O ramo de `process.env.VERCEL` é resíduo defensivo, não um modo
  // suportado aqui: onde essa variável existe, o standalone precisa ficar
  // desligado porque Next 16.3 + adapter + standalone quebra o onBuildComplete
  // com ENOENT next-server.js.nft.json (#96646).
  output: process.env.VERCEL ? undefined : "standalone",
  /**
   * O `standalone` copia SÓ o que o file tracing detecta — e ele não detecta
   * tudo de `@swc/helpers`.
   *
   * Medido no build da `main`: o pacote real tem 108 arquivos em `esm/`, e o
   * standalone levava **2**. Em runtime o Node pedia
   * `@swc/helpers/esm/_interop_require_default`, não achava, e o container
   * subia em crashloop com `MODULE_NOT_FOUND` — a imagem construía, publicava e
   * só morria ao dar `docker compose up` na VPS.
   *
   * Não aparecia no `next@16.3.0`: aquela versão resolvia o helper pelo CJS. O
   * bump para `16.3.1` passou a resolvê-lo por `exports`/ESM, e o buraco do
   * trace virou falha dura. Como o helper é injetado pelo COMPILADOR (nenhum
   * arquivo nosso o importa), não há import para o trace seguir — a inclusão
   * precisa ser declarada.
   *
   * O glob passa pelo layout do pnpm (`.pnpm/@swc+helpers@<versão>/…`) porque é
   * onde o pacote realmente mora aqui; o `*` cobre o bump de versão seguinte
   * sem exigir que alguém lembre de editar esta linha.
   *
   * TERCEIRO padrão, medido numa instalação real em 2026-09-17: o próprio
   * `pdfjs-dist` (35 MB / 554 arquivos em `.pnpm`) sai do standalone **inteiro**
   * — 0 arquivos —, não só o binário nativo do canvas. `extractPdfText`
   * (lib/ai/rag/extractors/pdf.ts) importa `"pdfjs-dist/legacy/build/pdf.mjs"`
   * por STRING LITERAL, e mesmo assim o tracer não segue: esse subpath não
   * está no mapa de `exports` do `package.json` do pacote, então o NFT não
   * tem como validar a resolução e não inclui nenhum arquivo do pacote — não
   * é o mesmo defeito parcial do `@swc/helpers` (que perdia 106 de 108
   * arquivos), é ausência total. Efeito em produção: toda tentativa de
   * ensinar o agente com PDF cai no catch de `PdfExtractError` com
   * "Cannot find package 'pdfjs-dist'", e `lib/ai/rag/ingest/documento.ts`
   * reembala isso na mensagem genérica de "só imagens escaneadas" — o
   * operador não tinha como saber que o problema era o build, não o arquivo.
   */
  outputFileTracingIncludes: {
    "/**": [
      "./node_modules/.pnpm/@swc+helpers@*/node_modules/@swc/helpers/**",
      // Mesmo defeito do @swc/helpers acima: js-binding.js do @napi-rs/canvas
      // resolve o binário nativo com `require()` computado em runtime
      // (process.platform/isMusl()), então o tracer não o segue e o
      // standalone sobe sem o binário — pdfjs-dist quebra no import com
      // "DOMMatrix is not defined" (lib/ai/rag/extractors/pdf.ts).
      //
      // São DOIS padrões, e o motivo de não ser um `@napi-rs/**` só está
      // medido: dentro de `@napi-rs/` o pnpm põe, ao lado do pacote real, um
      // SYMLINK por plataforma (`canvas-linux-x64-gnu` ->
      // `../../../@napi-rs+canvas-linux-x64-gnu@…`). O glob casa o symlink, o
      // Turbopack tenta lê-lo como arquivo para calcular o hash do
      // `.nft.json`, e o build morre com `Is a directory (os error 21)` —
      // não no import, no EMIT. Apontando para o conteúdo de cada pacote em
      // vez de para o diretório que os agrega, nenhum symlink é visitado.
      "./node_modules/.pnpm/@napi-rs+canvas@*/node_modules/@napi-rs/canvas/**",
      "./node_modules/.pnpm/@napi-rs+canvas-*/node_modules/@napi-rs/*/*.node",
      // pdfjs-dist em si (ver comentário acima).
      "./node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/**",
      // pdfkit (dependência do @react-pdf/renderer): o build ESM registra as
      // fontes padrão com `createRequire(import.meta.url)("#standard-fonts/…")`.
      // O Turbopack (o build padrão daqui) rastreia esses `.cjs`: medido na
      // imagem oficial 1.109.0, os 14 estão lá e o PDF com Helvetica sai. O
      // tracer do webpack (`next build --webpack`) segue só o `import`
      // estático (os `.mjs`), e aí todo PDF com Helvetica/Times/Courier morre
      // em `MODULE_NOT_FOUND …/pdfkit/js/standard-fonts/Helvetica.cjs`. A
      // linha deixa os dois builds iguais (192 KB, já presentes no Turbopack).
      "./node_modules/.pnpm/pdfkit@*/node_modules/pdfkit/js/standard-fonts/**",
    ],
  },
  reactStrictMode: true,
  poweredByHeader: false,
  // typedRoutes moved out of experimental in Next 15.5+
  typedRoutes: true,
  experimental: {
    optimizePackageImports: ["@phosphor-icons/react", "lucide-react", "date-fns"],
    // O proxy.ts casa /api e o Next só repassa à rota os primeiros N bytes do
    // corpo; abaixo do teto da rota o upload chega cortado (padrão: 10 MB).
    // A mesma folga de 1 MiB que o `lerCorpoComTeto` das rotas de mídia.
    proxyClientMaxBodySize: MAX_MEDIA_BYTES + 1_048_576,
  },
  images: {
    // O app não usa next/image de fato (só <img> raw); desligar o otimizador
    // evita exigir o binário `sharp` no runtime do container.
    unoptimized: true,
    remotePatterns: [
      // Supabase Storage (assinado)
      { protocol: "https", hostname: "*.supabase.co" },
      { protocol: "https", hostname: "*.supabase.in" },
    ],
  },
  async headers() {
    return [
      {
        source: "/notify-sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        // Tudo menos `/chat/`: a janela do chat é embutida em site de cliente (iframe), então
        // não pode levar `X-Frame-Options: DENY` nem `frame-ancestors 'none'`. Ver o bloco abaixo.
        source: "/((?!chat/).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // O proxy na frente não manda HSTS — o Caddy do kit não manda, e o Traefik
          // da hospedagem e o Cloudflare só mandam se alguém configurar: quem responde
          // pelo transporte é a origem. Sem isto, quem já abriu o painel em https e
          // depois chega por http volta a trafegar em claro.
          // Sem includeSubDomains: o domínio é do cliente e pode ser o apex; o app
          // não sabe se os subdomínios dele têm HTTPS.
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          // CSP de ENFORCE com só o que não depende de nonce:
          //  - `frame-ancestors` repete o DENY para navegador que só entende CSP;
          //  - `object-src 'none'` fecha <object>/<embed> — nenhuma tela do app usa;
          //  - `base-uri` impede tag injetada de mudar a base dos links relativos;
          //  - `form-action` impede formulário forjado para fora.
          // `script-src`/`style-src`/`connect-src`/`img-src` NÃO entram aqui: o Next
          // injeta bootstrap inline e o app abre WebSocket — sem nonce e sem medição,
          // política disso quebra a tela. Elas viajam na CSP de observação abaixo.
          {
            key: "Content-Security-Policy",
            value:
              "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
          },
          // Report-Only: registra o que a política alvo barraria, sem barrar nada.
          { key: "Content-Security-Policy-Report-Only", value: CSP_EM_OBSERVACAO },
          // microphone=(self): o gravador de voz do composer (PTT estilo WhatsApp)
          // usa getUserMedia({audio}); microphone=() bloquearia em TODA origem,
          // inclusive a própria — daria "microphone is not allowed in this document".
          // Câmera e geolocalização seguem bloqueadas (não usadas).
          // notifications=(self): bandeja do SO quando a janela está minimizada.
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(self), geolocation=(), notifications=(self)",
          },
        ],
      },
      {
        // A janela do chat (`/chat/<chave>`): só o que vale para qualquer resposta. Sem
        // `X-Frame-Options` e sem CSP de enquadramento: quem decide quem embute é a própria
        // rota, por conexão (`frame-ancestors` com as origens permitidas).
        source: "/chat/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(self), geolocation=(), notifications=(self)",
          },
        ],
      },
      {
        // O painel comercial na TV (`/painel/<chave>`, sem login): a chave está no caminho. Fora de
        // busca, e o navegador não manda o endereço (com a chave) a nenhum outro site. Fica DEPOIS
        // do grupo geral de propósito: com a mesma chave de cabeçalho, vale a última regra que casa.
        // O resto (HSTS, DENY, CSP) vem do grupo geral. Sem `Cache-Control` aqui: a página é
        // dinâmica e o Next já responde `private, no-store`.
        source: "/painel/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  // For all available options, see:
  // https://www.npmjs.com/package/@sentry/webpack-plugin#options

  org: "automatik-labs",

  project: "javascript-nextjs",

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  // For all available options, see:
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

  // Upload a larger set of source maps for prettier stack traces (increases build time)
  widenClientFileUpload: true,

  // Route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
  // This can increase your server load as well as your hosting bill.
  // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
  // side errors will fail.
  tunnelRoute: "/monitoring",

  webpack: {
    // Herança do wizard do Sentry (instrumentação automática de cron monitors).
    // Inerte aqui: o bloco `webpack:` inteiro é ignorado pelo build de produção,
    // que roda Turbopack (ver Dockerfile). Fica como resíduo defensivo, não como
    // modo de build suportado por este repositório.
    // https://docs.sentry.io/product/crons/
    automaticVercelMonitors: true,

    // Tree-shaking options for reducing bundle size
    treeshake: {
      // Automatically tree-shake Sentry logger statements to reduce bundle size
      removeDebugLogging: true,
    },
  },
});
