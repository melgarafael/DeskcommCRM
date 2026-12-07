/**
 * A MARCA NA BANCADA — o que falta para a marca do revendedor aparecer DENTRO
 * das fotos do curso.
 *
 * ─── O que já está feito, e o que este módulo acrescenta ─────────────────────
 *
 * O site do curso já sabe trocar a marca (`curso/marca.ts`, PR #5770): título,
 * cabeçalho, cor e descrição do `index.html`. As FOTOS, não: elas são imagens
 * de uma instalação real, e a instalação da bancada não tinha marca nenhuma —
 * o logo era o do produto e o nome, o da clínica de demonstração. Um revendedor
 * que publica o curso para o cliente final continua vendo o DeskComm dentro das
 * telas.
 *
 * Este módulo é a ponte: ele aplica a marca do revendedor NA BENCHADA, antes
 * das capturas, para que as fotos saiam com a marca que o site vai ostentar.
 *
 * ─── O MESMO arquivo de configuração, e por quê ──────────────────────────────
 *
 * A configuração é lida por `lerMarca` (`curso/marca.ts`) — a MESMA função que
 * monta o site. Um arquivo só para as duas coisas: a marca do site e a marca
 * das fotos não podem divergir, e dois arquivos divergentes são um defeito
 * esperando acontecer. Este módulo NÃO repete as regras do contrato: ele
 * acrescenta a única que é do banco, e recusa o resto.
 *
 * ─── Por que a marca vai nas DUAS camadas ───────────────────────────────────
 *
 * A pilha de marca do produto tem duas pontas, e a foto passa pelas duas:
 *
 *   - `platform_branding` — a marca da INSTALAÇÃO. Pinta o login, o e-mail de
 *     recuperação, o cabeçalho da tela de erro e a casca padrão. É a única
 *     camada que existe ANTES de qualquer organização.
 *   - `organizations.settings.branding` — a marca da ORGANIZAÇÃO. Pinta o menu
 *     lateral e as telas internas de `/app`.
 *
 * Aplicar só uma deixa metade da foto com a marca do produto. Aplicar as duas
 * é o que faz a foto_combinar com o site: o mesmo nome, o mesmo tom, o mesmo
 * símbolo nas duas pontas.
 *
 * ─── Por que os MESMOS escritores do produto ──────────────────────────────────
 *
 * Nenhum SQL novo. A escrita passa pelas funções que o produto já usa, e cada
 * uma delas carrega o gate que a torna segura:
 *
 *   - `fn_definir_marca_da_organizacao(p_org, p_actor, p_marca)` — merge
 *     ATÔMICO no jsonb (sem read-modify-write, sem tocar nas outras chaves de
 *     `settings`), valida o hex, re-resolve o papel no banco e levanta 42501
 *     para quem não for admin.
 *   - `fn_definir_logo_por_tema_da_organizacao(p_org, p_actor, p_path, p_tema)`
 *     — grava `logo_path` e ASSERVA o prefixo `<organizationId>/` DENTRO do
 *     banco, para que o `service_role` não apague o logo de outro escopo.
 *
 * A marca da INSTALAÇÃO não tem função: é a linha única `platform_branding`,
 * escrita por `upsert` com `seeded_from_env: false` — o mesmo caminho de
 * `app/api/v1/marca/logo/route.ts`. Sem esse campo, o `.env` reescreveria a
 * escolha do revendedor no render seguinte.
 *
 * ─── Por que o MESMO farejador de bytes ─────────────────────────────────────
 *
 * O tipo do arquivo sai da ASSINATURA, nunca do `Content-Type` que o cliente
 * escolheu (`lib/branding/logo-arquivo.ts`). SVG é recusado — é XML com
 * `<script>` executável. Reusar o farejador do produto é o que impede a
 * bancada de aceitar um arquivo que a tela de marca recusaria.
 *
 * ─── O que NÃO é daqui ──────────────────────────────────────────────────────
 *
 * Esta é uma bancada de CURSO: um banco local descartável, seeded e recriado a
 * cada lição. O script recusa qualquer Supabase que não seja local
 * (`curso/seguranca.ts`), e a marca é escrita com o DONO da instalação, que é
 * admin da organização — o papel que as funções exigem.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { type SupabaseClient, createClient } from "@supabase/supabase-js";

import { BUCKET_DE_LOGOS, prefixoDaOrganizacao } from "../lib/branding/logo";
import { extensaoDe, farejarTipo, pareceSvg } from "../lib/branding/logo-arquivo";
import { normalizarHex } from "../lib/branding/rampa";
import { type MarcaDoCurso } from "./marca";
import { exigirHttpLocal } from "./seguranca";

/**
 * A ÚNICA regra que este módulo acrescenta ao contrato do site.
 *
 * O site aceita `.svg`, `.png` e `.webp` porque um site estático não tem bucket
 * nem Content-Type: o arquivo é copiado para o pacote e aberto pelo navegador.
 * A foto, não: a marca vai para o bucket `brand-logos`, que aceita
 * `image/png` e `image/jpeg` — e o produto recusa SVG por decisão de
 * segurança, não por limitação do bucket.
 *
 * A consequência é explícita: quem tem a logo em SVG publica o site com a
 * marca e precisa de um PNG para ter as fotos com a marca. A recusa diz
 * exatamente isso, porque a alternativa (descobrir por uma foto com o logo do
 * produto no meio) é a que ninguém percebe.
 */
export function logoAceitoPelaBancada(caminho: string): boolean {
  // Só PNG, e o motivo é o CONTRATO DO SITE: `curso/marca.ts` aceita `.svg`,
  // `.png` e `.webp`. O bucket do produto aceita `image/png` e `image/jpeg`, e o
  // farejador de bytes recusa SVG por segurança. O único formato aceito pelos
  // TRÊS — site, bucket e farejador — é PNG.
  //
  // Por que a regra mora aqui e não no contrato do site: o site é um pacote
  // estático, sem bucket e sem Content-Type, e o PNG é só uma das opções
  // dele. A foto sobe ao bucket `brand-logos`, que é do PRODUTO — e o produto
  // não aceita SVG nem WebP. Quem publica com SVG precisa de um PNG para ter
  // as fotos com a marca; a recusa diz isso, porque a alternativa (descobrir
  // por uma foto com o logo do produto no meio) é a que ninguém percebe.
  return /\.png$/i.test(caminho);
}

/**
 * Os BYTES do logo do revendedor, já farejados.
 *
 * O farejador do PRODUTO decide (`farejarTipo`): SVG e o que não é PNG/JPEG
 * são recusados, e a recusa sai pelo mesmo caminho do resto do produto.
 */
export function bytesDoLogo(
  curso: string,
  marca: MarcaDoCurso,
): { bytes: Buffer; extensao: "png" | "jpg" } | null {
  if (!marca.logo) return null;
  // `curso` é a raiz do REPOSITÓRIO: o arquivo do revendedor fica em
  // `<raiz>/curso/site/marca/...`, o mesmo lugar de onde o site o copia.
  const origem = path.join(curso, "curso", "site", marca.logo);
  let bytes: Buffer;
  try {
    bytes = readFileSync(origem);
  } catch {
    throw new Error(`logo ausente: ${marca.logo} precisa existir em curso/site/marca/`);
  }
  if (bytes.length === 0) throw new Error(`logo vazio: ${marca.logo}`);

  // SVG primeiro, para a recusa EXPLÍCITA: `farejarTipo` devolveria "tipo não
  // suportado", que não diz à pessoa o que fazer.
  if (pareceSvg(bytes)) {
    throw new Error(
      `logo em SVG recusado: ${marca.logo} — o produto não aceita SVG (é XML com script executável); mande PNG`,
    );
  }
  const tipo = farejarTipo(bytes);
  if (tipo === null) {
    throw new Error(`logo em formato não suportado: ${marca.logo} — mande PNG`);
  }
  return { bytes, extensao: extensaoDe(tipo) };
}

/**
 * O nome do arquivo no bucket, derivado do CONTEÚDO.
 *
 * A forma é a que o BANCO impõe: `fn_definir_logo_por_tema_da_organizacao` e o
 * CHECK de `platform_branding.logo_path` aceitam só
 * `<prefixo>/<uuid>.png|jpg`. Um sha256 cru não passaria — daí o nome nascer
 * com a FORMA de uuid (8-4-4-4-12 hex), tirada do hash dos bytes com os bits de
 * versão e de variante fixados, que é o que um uuid v4 tem.
 *
 * Por que o NOME, e não um uuid aleatório: a semente roda ANTES DE CADA
 * LIÇÃO. Com caminho novo a cada rodada, o bucket enchia de órfão — um
 * arquivo por lição, sem dono. O caminho pelo conteúdo faz a reexecução
 * gravar o MESMO objeto, e o `upsert` não falha por já existir.
 */
export function nomeDoLogoPorConteudo(bytes: Buffer): string {
  // 32 dígitos hex são os 128 bits de um uuid — sem versão nem variante. O
  // hash dá 64; os 32 primeiros bastam, porque o resto só seria ruído.
  const bruto = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  // Versão 4 no dígito 12 e variante RFC 4122 no dígito 16: os mesmos bits que
  // `crypto.randomUUID()` grava, para que o caminho pareça — e seja — o que o
  // produto grava.
  const comVersao = bruto.slice(0, 12) + "4" + bruto.slice(13);
  const nibble = Number.parseInt(comVersao[16]!, 16);
  const comVariante =
    comVersao.slice(0, 16) + ((nibble & 0x3) | 0x8).toString(16) + comVersao.slice(17);
  return [
    comVariante.slice(0, 8),
    comVariante.slice(8, 12),
    comVariante.slice(12, 16),
    comVariante.slice(16, 20),
    comVariante.slice(20, 32),
  ].join("-");
}

/**
 * Aplica a marca na bancada: nome, cor e logo nas DUAS camadas.
 *
 * O logo é enviado ao bucket `brand-logos` e o CAMINHO gravado — nunca a URL.
 * A URL pública de um objeto no Storage é função do caminho e do host do
 * projeto: gravá-la amarraria a marca da bancada a um host que é só dela, e a
 * regra do produto (doutrina DIRC, letra C) é gravar o caminho.
 *
 * Devolve um resumo do que foi gravado — para o log da captura, que é a prova
 * de que a foto foi tirada com a marca da pessoa e não com a do produto.
 */
export async function aplicarMarcaNaBancada(opcoes: {
  db: SupabaseClient;
  organizationId: string;
  actorId: string;
  marca: MarcaDoCurso;
  /** A raiz do repositório — para achar `curso/site/marca/`. */
  curso: string;
}): Promise<{ nome: string; cor: string; logo: string | null }> {
  const { db, organizationId, actorId, marca, curso } = opcoes;

  // A INSTALAÇÃO: a linha única que pinta o login e o e-mail. `upsert` (não
  // `update`) porque numa instalação sem marca a linha ainda não existe, e
  // `update` casaria zero linhas devolvendo sucesso — a forma exata do
  // defeito medido na issue #144.
  const hex = normalizarHex(marca.cor);

  const logo = bytesDoLogo(curso, marca);
  let caminhoDaInstalacao: string | null = null;
  let caminhoDaOrganizacao: string | null = null;

  if (logo) {
    if (!logoAceitoPelaBancada(marca.logo!)) {
      throw new Error(
        `logo ${marca.logo} não pode entrar nas fotos: o bucket do produto aceita PNG — mande um PNG para as fotos (o site aceita SVG e WebP, mas as fotos não)`,
      );
    }
    // O caminho é derivado do CONTEÚDO, para que a reexecução da semente
    // (antes de cada lição) grave o MESMO objeto — e o bucket da bancada não
    // encha de órfão. A forma do nome é a que o BANCO impõe (uuid); o motivo
    // de não ser aleatório está em `nomeDoLogoPorConteudo`.
    const nome = nomeDoLogoPorConteudo(logo.bytes);
    const extensao = logo.extensao;
    // O prefixo da instalação é `platform/`; o da organização é o próprio id.
    caminhoDaInstalacao = `platform/${nome}.${extensao}`;
    const enviado = await db.storage.from(BUCKET_DE_LOGOS).upload(caminhoDaInstalacao, logo.bytes, {
      contentType: extensao === "png" ? "image/png" : "image/jpeg",
      upsert: true,
    });
    if (enviado.error) {
      throw new Error(`upload do logo da instalação falhou: ${enviado.error.message}`);
    }
    caminhoDaOrganizacao = `${prefixoDaOrganizacao(organizationId)}${nome}.${extensao}`;
    const enviadoDaOrg = await db.storage
      .from(BUCKET_DE_LOGOS)
      .upload(caminhoDaOrganizacao, logo.bytes, {
        contentType: extensao === "png" ? "image/png" : "image/jpeg",
        upsert: true,
      });
    if (enviadoDaOrg.error) {
      // NADA é apagado aqui, e o motivo mudou quando o caminho passou a ser
      // derivado do CONTEÚDO: o objeto da instalação não é órfão — é o mesmo
      // arquivo que a rodada anterior gravou, e que o banco pode estar
      // apontando. Apagá-lo por causa de uma falha na ORGANIZAÇÃO destruiria
      // uma marca que estava de pé.
      throw new Error(`upload do logo da organização falhou: ${enviadoDaOrg.error.message}`);
    }
  }

  const { error: erroDaInstalacao } = await db
    .from("platform_branding")
    .upsert(
      {
        id: 1,
        app_name: marca.nome,
        accent_hex: hex,
        ...(caminhoDaInstalacao ? { logo_path: caminhoDaInstalacao } : {}),
        // `seeded_from_env: false`: a linha passa a ser HUMANA, e o `.env` não
        // pode reescrever a escolha do revendedor no render seguinte.
        seeded_from_env: false,
      },
      { onConflict: "id" },
    );
  if (erroDaInstalacao) {
    throw new Error(`marca da instalação não gravada: ${erroDaInstalacao.message}`);
  }

  // A ORGANIZAÇÃO: a RPC do produto, que faz o merge atômico do jsonb e
  // re-resolve o papel no banco.
  const { data: linhas, error: erroDaOrganizacao } = await db.rpc("fn_definir_marca_da_organizacao", {
    p_org: organizationId,
    p_actor: actorId,
    p_marca: { app_name: marca.nome, accent_hex: hex },
  });
  if (erroDaOrganizacao) {
    throw new Error(`marca da organização não gravada: ${erroDaOrganizacao.message}`);
  }
  if (linhas !== 1) {
    throw new Error(`marca da organização não gravada: a organização não casou (${linhas} linhas)`);
  }

  if (caminhoDaOrganizacao) {
    const { data: linhasDoLogo, error: erroDoLogo } = await db.rpc(
      "fn_definir_logo_por_tema_da_organizacao",
      {
        p_org: organizationId,
        p_actor: actorId,
        p_path: caminhoDaOrganizacao,
        p_tema: "claro",
      },
    );
    if (erroDoLogo) {
      throw new Error(`logo da organização não gravado: ${erroDoLogo.message}`);
    }
    if (linhasDoLogo !== 1) {
      throw new Error(`logo da organização não gravado: a organização não casou (${linhasDoLogo} linhas)`);
    }
  }

  return { nome: marca.nome, cor: hex, logo: caminhoDaOrganizacao };
}

/**
 * O cliente da bancada. Mesma regra do resto do curso: só Supabase LOCAL, e
 * a chave de serviço vem do ambiente — nunca do corpo de um comando.
 */
export function clienteDaBancada(url: string | undefined, chave: string | undefined): SupabaseClient {
  const base = exigirHttpLocal(url ?? "");
  if (!chave) throw new Error("defina SUPABASE_SERVICE_ROLE_KEY para aplicar a marca da bancada");
  return createClient(base, chave, { auth: { autoRefreshToken: false, persistSession: false } });
}
