// @vitest-environment node
/**
 * A MARCA DA BANCADA — o contrato que faz a marca do revendedor aparecer
 * DENTRO das fotos do curso.
 *
 * O site do curso já troca a marca (`curso/marca.ts`, PR #5770). As fotos não:
 * elas são imagens de uma instalação real, e a instalação da bancada não tinha
 * marca nenhuma — o logo era o do produto e o nome, o da clínica de
 * demonstração. Um revendedor que publica o curso para o cliente final
 * continua vendo o DeskComm dentro das telas.
 *
 * Este teste guarda as QUATRO promessas que fecham esse buraco:
 *
 * 1. a configuração é a MESMA do site — um arquivo só para as duas coisas,
 *    para que a marca do site e a das fotos não possam divergir;
 * 2. o logo é julgado pelos BYTES, pelo mesmo farejador do produto: SVG é
 *    recusado (é XML com `<script>` executável), e o que não é PNG/JPEG
 *    também;
 * 3. o caminho gravado é o CAMINHO no bucket, nunca a URL — a URL pública é
 *    função do caminho e do host do projeto, e gravá-la amarraria a marca da
 *    bancada a um host que é só dela;
 * 4. a marca vai nas DUAS camadas (instalação e organização), porque a foto
 *    passa pelo login E pelo menu, e uma camada só deixaria metade da foto com
 *    a marca do produto.
 */
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { lerMarca, type MarcaDoCurso } from "./marca";
import {
  aplicarMarcaNaBancada,
  bytesDoLogo,
  clienteDaBancada,
  logoAceitoPelaBancada,
  nomeDoLogoPorConteudo,
} from "./marca-da-bancada";

const RAIZ = process.cwd();

const MARCA: MarcaDoCurso = {
  nome: "Acme Academy",
  cor: "#0a5c36",
  titulo: "Curso Acme Academy",
  descricao: "Curso em imagens da Acme Academy: cada tela com fotos reais.",
  base: "/curso/",
};

/** Um PNG de verdade: os 8 bytes da assinatura + um IHDR mínimo. */
const PNG_MINIMO = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89,
]);

/** Um SVG de verdade — o que a bancada precisa recusar. */
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  "utf8",
);

/** Cria a pasta de logo do revendedor — a mesma que o site usa. */
function comLogo(nomeArquivo: string, bytes: Buffer): string {
  const pasta = path.join(RAIZ, "curso", "site", "marca");
  fs.mkdirSync(pasta, { recursive: true });
  fs.writeFileSync(path.join(pasta, nomeArquivo), bytes);
  return nomeArquivo;
}

describe("marca da bancada: a configuração é a MESMA do site", () => {
  it("o contrato da bancada aceita o mesmo arquivo do site", () => {
    const marca = lerMarca(
      JSON.stringify({
        nome: "Acme Academy",
        logo: "marca/logo.png",
        cor: "#0a5c36",
        titulo: "Curso Acme Academy",
        descricao: "Curso em imagens da Acme Academy: cada tela com fotos reais.",
        base: "/curso/",
      }),
    );

    expect(marca.nome).toBe("Acme Academy");
    expect(marca.logo).toBe("marca/logo.png");
    expect(marca.cor).toBe("#0a5c36");
  });

  it("a marca da bancada e a do site leem o MESMO contrato", () => {
    // Se este arquivo mudar de forma, os dois lados mudam juntos — que é o
    // ponto: um arquivo de configuração só.
    const fonte = fs.readFileSync(path.join(RAIZ, "curso", "marca-da-bancada.ts"), "utf8");
    expect(fonte).toContain('from "./marca"');
    expect(fonte).toContain("MarcaDoCurso");
  });
});

describe("marca da bancada: o logo é julgado pelos bytes", () => {
  it("aceita PNG e devolve os bytes", () => {
    comLogo("teste-png.png", PNG_MINIMO);

    const resultado = bytesDoLogo(RAIZ, { ...MARCA, logo: "marca/teste-png.png" });

    expect(resultado?.extensao).toBe("png");
    expect(resultado?.bytes.length).toBe(PNG_MINIMO.length);
  });

  it("recusa SVG — o produto recusa, e a bancada não pode divergir", () => {
    comLogo("teste.svg", SVG);

    expect(() => bytesDoLogo(RAIZ, { ...MARCA, logo: "marca/teste.svg" })).toThrow(/SVG recusado/);
  });

  it("recusa o que não é PNG nem JPG", () => {
    comLogo("teste.webp", Buffer.from("isto nao e imagem", "utf8"));

    expect(() => bytesDoLogo(RAIZ, { ...MARCA, logo: "marca/teste.webp" })).toThrow(
      /não suportado/,
    );
  });

  it("recusa logo ausente", () => {
    expect(() => bytesDoLogo(RAIZ, { ...MARCA, logo: "marca/nao-existe.png" })).toThrow(/ausente/);
  });

  it("diz que só PNG serve para as fotos, porque o bucket do produto aceita PNG e JPG", () => {
    expect(logoAceitoPelaBancada("marca/logo.png")).toBe(true);
    expect(logoAceitoPelaBancada("marca/logo.svg")).toBe(false);
    expect(logoAceitoPelaBancada("marca/logo.webp")).toBe(false);
  });
});

describe("marca da bancada: as duas camadas recebem a marca", () => {
  /** Um cliente de Supabase que registra o que foi escrito. */
  function clienteFalso() {
    const chamadas: Array<{ tipo: string; alvo: string; dados: unknown }> = [];
    const db = {
      from: (alvo: string) => ({
        upsert: async (dados: unknown) => {
          chamadas.push({ tipo: "upsert", alvo, dados });
          return { data: null, error: null };
        },
      }),
      storage: {
        from: (bucket: string) => ({
          upload: async (caminho: string, bytes: Buffer) => {
            chamadas.push({ tipo: "upload", alvo: `${bucket}:${caminho}`, dados: bytes.length });
            return { data: null, error: null };
          },
          remove: async () => ({ data: null, error: null }),
        }),
      },
      rpc: async (nome: string, dados: Record<string, unknown>) => {
        chamadas.push({ tipo: "rpc", alvo: nome, dados });
        return { data: 1, error: null };
      },
    };
    return { db: db as never, chamadas };
  }

  const ORG = "11111111-2222-4333-8444-555555555555";
  const ATOR = "66666666-7777-4888-8999-000000000000";

  it("sem logo, grava nome e cor nas duas camadas", async () => {
    const { db, chamadas } = clienteFalso();

    const resultado = await aplicarMarcaNaBancada({
      db,
      organizationId: ORG,
      actorId: ATOR,
      marca: MARCA,
      curso: RAIZ,
    });

    expect(resultado.nome).toBe("Acme Academy");
    const instalacao = chamadas.find((c) => c.tipo === "upsert");
    expect(instalacao?.alvo).toBe("platform_branding");
    expect(instalacao?.dados).toMatchObject({
      id: 1,
      app_name: "Acme Academy",
      accent_hex: "#0a5c36",
      seeded_from_env: false,
    });
    const rpc = chamadas.find(
      (c) => c.tipo === "rpc" && c.alvo === "fn_definir_marca_da_organizacao",
    );
    expect(rpc?.dados).toMatchObject({ p_org: ORG, p_actor: ATOR });
    // O NOME E A COR TAMBÉM vão para a organização: sem isto, a camada dela
    // ficaria com o nome e a cor do produto, e o menu da foto —
    // `activeOrg.marca.nome` — continuaria dizendo DeskcommCRM. A asserção
    // olha o CONTEÚDO enviado, porque `toMatchObject` sem o nome passaria
    // mesmo com a escrita quebrada.
    expect(rpc?.dados).toMatchObject({
      p_marca: { app_name: "Acme Academy", accent_hex: "#0a5c36" },
    });
  });

  it("com logo, sobe o arquivo e grava o CAMINHO, nunca a URL", async () => {
    comLogo("teste-bancada.png", PNG_MINIMO);
    const { db, chamadas } = clienteFalso();

    const resultado = await aplicarMarcaNaBancada({
      db,
      organizationId: ORG,
      actorId: ATOR,
      marca: { ...MARCA, logo: "marca/teste-bancada.png" },
      curso: RAIZ,
    });

    // O caminho gravado é `prefixo/uuid.png` — sem host, sem URL.
    expect(resultado.logo).toMatch(new RegExp(`^${ORG}/[0-9a-f-]{36}\\.png$`));
    const uploads = chamadas.filter((c) => c.tipo === "upload");
    expect(uploads).toHaveLength(2);
    expect(uploads[0]?.alvo).toMatch(/^brand-logos:platform\//);
    expect(uploads[1]?.alvo).toMatch(new RegExp(`^brand-logos:${ORG}/`));
    const gravacaoDoLogo = chamadas.find(
      (c) => c.tipo === "rpc" && c.alvo === "fn_definir_logo_por_tema_da_organizacao",
    );
    expect(gravacaoDoLogo?.dados).toMatchObject({ p_tema: "claro" });
  });

  it("o nome do arquivo é derivado do CONTEÚDO, para a reexecução não deixar órfão", async () => {
    comLogo("teste-estavel.png", PNG_MINIMO);
    const { db } = clienteFalso();

    const primeira = await aplicarMarcaNaBancada({
      db,
      organizationId: ORG,
      actorId: ATOR,
      marca: { ...MARCA, logo: "marca/teste-estavel.png" },
      curso: RAIZ,
    });
    const segunda = await aplicarMarcaNaBancada({
      db,
      organizationId: ORG,
      actorId: ATOR,
      marca: { ...MARCA, logo: "marca/teste-estavel.png" },
      curso: RAIZ,
    });

    // A semente roda antes de CADA lição: o caminho tem que ser o mesmo.
    expect(segunda.logo).toBe(primeira.logo);
    expect(nomeDoLogoPorConteudo(PNG_MINIMO)).toBe(nomeDoLogoPorConteudo(PNG_MINIMO));
  });

  it("o nome do arquivo tem a forma de uuid que o banco exige", () => {
    const nome = nomeDoLogoPorConteudo(PNG_MINIMO);

    expect(nome).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // E o prefixo do produto continua sendo o do produto.
    expect(`platform/${nome}.png`).toMatch(
      /^platform\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.png$/,
    );
  });

  it("sem logo configurado, nenhuma escrita no bucket acontece", async () => {
    const { db, chamadas } = clienteFalso();

    await aplicarMarcaNaBancada({
      db,
      organizationId: ORG,
      actorId: ATOR,
      marca: MARCA,
      curso: RAIZ,
    });

    expect(chamadas.filter((c) => c.tipo === "upload")).toHaveLength(0);
  });

  it("recusa o logo em SVG antes de subir qualquer arquivo", async () => {
    comLogo("teste-recusa.svg", SVG);
    const { db, chamadas } = clienteFalso();

    await expect(
      aplicarMarcaNaBancada({
        db,
        organizationId: ORG,
        actorId: ATOR,
        marca: { ...MARCA, logo: "marca/teste-recusa.svg" },
        curso: RAIZ,
      }),
    ).rejects.toThrow(/SVG recusado/);
    expect(chamadas.filter((c) => c.tipo === "upload")).toHaveLength(0);
  });

  it("recusa o logo em WebP — o site aceita, as fotos não", async () => {
    comLogo("teste-recusa.webp", PNG_MINIMO);
    const { db, chamadas } = clienteFalso();

    await expect(
      aplicarMarcaNaBancada({
        db,
        organizationId: ORG,
        actorId: ATOR,
        marca: { ...MARCA, logo: "marca/teste-recusa.webp" },
        curso: RAIZ,
      }),
    ).rejects.toThrow(/não pode entrar nas fotos/);
    expect(chamadas.filter((c) => c.tipo === "upload")).toHaveLength(0);
  });
});

describe("marca da bancada: a bancada é LOCAL e só local", () => {
  it("recusa Supabase que não seja local", () => {
    expect(() => clienteDaBancada("https://exemplo.supabase.co", "chave")).toThrow(/localhost/);
  });

  it("recusa sem chave de serviço", () => {
    expect(() => clienteDaBancada("http://127.0.0.1:54321", undefined)).toThrow(
      /SUPABASE_SERVICE_ROLE_KEY/,
    );
  });
});

describe("marca da bancada: entra DEPOIS do estado de fábrica", () => {
  // A restauração regrava `platform_branding` e `organizations.settings` a partir do snapshot.
  // Antes dela, a marca seria desfeita na mesma rodada ou congelada no snapshot.
  it("a semente chama a marca depois de voltarAoEstadoDeFabrica", () => {
    const semente = fs.readFileSync(path.join(RAIZ, "curso/semear-demonstracao.ts"), "utf8");
    const restaura = semente.indexOf("await voltarAoEstadoDeFabrica(");
    const marca = semente.indexOf("await aplicarMarcaDaBancadaSePedida(");
    expect(restaura).toBeGreaterThan(-1);
    expect(marca).toBeGreaterThan(restaura);
  });
});
