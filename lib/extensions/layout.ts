/**
 * O GANCHO de LAYOUT das extensões — o contrato que fecha a issue #5977 sem
 * fork.
 *
 * ── A condição do DONO está nesta assinatura ────────────────────────────────
 *
 * Pediram "layouts prontos feitos pela comunidade, escolhidos pela instalação
 * ou pela pessoa, sem manter fork". Um layout de terceiro aqui NÃO é CSS nem
 * JavaScript do pacote: o manifesto nomeia UMA disposição de uma lista FECHADA
 * deste host, a organização escolhe qual e a tela escolhida (hoje a Inbox)
 * aplica somente a disposição. Cores continuam sendo assunto do tema
 * (`lib/extensions/tema.ts`) e da marca — este módulo não emite token, cor nem
 * `style`, e a prova de que ele não pinta nada mora no teste
 * `tests/unit/layout-de-extensao.test.ts`.
 *
 * ── Por que fechado, e por que por organização ─────────────────────────────
 *
 * A ADR 0005 (D7) só admitia tela de terceiro como tela PRÓPRIA do módulo. Um
 * ponto substituível aberto (HTML/CSS livre vindo do pacote) seria exatamente o
 * motivo de fork que a issue quer eliminar, com o poder de quebrar a tela do
 * núcleo e esconder dados. O caminho conservador é o mesmo do tema: o host
 * declara as variantes de disposição que sabe desenhar, o pacote pede uma, a
 * organização grava a escolha no `configuration` do vínculo e a tela lê a
 * escolha de volta. Remover a escolha (ou desativar a extensão) volta ao padrão
 * do produto, byte a byte — é a metade "remover" do teste.
 *
 * ── Como o exemplo "Inbox em trilho" se encaixa ────────────────────────────
 *
 * `inbox-em-trilho` é a disposição em que a ficha do contato nasce recolhida no
 * trilho estreito que a Inbox já sabe desenhar (#3004). Não é tela nova nem
 * código do pacote: é a mesma Inbox, com outra disposição inicial, e o atributo
 * `data-layout-de-extensao` deixa o estado legível para teste e depuração.
 */

import { z } from "zod";

/** As disposições que o host sabe desenhar. Lista FECHADA, como as paletas do tema. */
export const LAYOUTS_DE_EXTENSAO = ["inbox-em-trilho"] as const;
export type LayoutDeExtensao = (typeof LAYOUTS_DE_EXTENSAO)[number];

export function ehLayoutDeExtensao(valor: unknown): valor is LayoutDeExtensao {
  return (LAYOUTS_DE_EXTENSAO as readonly unknown[]).includes(valor);
}

/** A tela que cada disposição altera. Hoje só a Inbox; o mapa cresce sem abrir a lista. */
export const TELA_DO_LAYOUT = {
  "inbox-em-trilho": "inbox",
} as const satisfies Record<LayoutDeExtensao, "inbox">;
export type TelaDeLayout = (typeof TELA_DO_LAYOUT)[LayoutDeExtensao];

/**
 * O esquema da contribuição `contributions.layout`. Vive AQUI, e o manifesto
 * (`lib/extensions/manifest.ts`) o importa — uma só régua para o que o pacote
 * declara e para o que o host relê do artefato gravado.
 */
export const esquemaDaContribuicaoDeLayout = z
  .object({
    // O id é o nome de uma disposição desta lista fechada — nunca texto livre,
    // caminho de arquivo ou seletor CSS.
    id: z.enum(LAYOUTS_DE_EXTENSAO),
  })
  .strict();

export type ContribuicaoDeLayout = z.infer<typeof esquemaDaContribuicaoDeLayout>;

/**
 * Uma linha lida do banco: a configuração da ORGANIZAÇÃO (onde mora a
 * disposição escolhida) e o `contributions` do manifesto do artefato vigente.
 * O manifesto gravado é revalidado aqui, como no tema.
 */
export type LeituraDeLayoutDaOrganizacao = {
  /** O `configuration` do vínculo: chaves livres além de `layout` (density, show_description, theme…). */
  readonly configuracao: Readonly<Record<string, unknown>>;
  readonly contribuicao: unknown;
};

/**
 * Decide SE e QUAL disposição aplicar a partir das extensões ativas da
 * organização.
 *
 * `null` = nenhuma disposição de extensão (não escolheu, escolheu uma que
 * nenhuma extensão ativa oferece, ou mais de uma extensão disputa o mesmo
 * layout — empate vira negação, porque a tela não pode depender da ordem de
 * consulta). Só exatamente um candidato faz o layout nascer.
 */
export function layoutAplicavel(
  linhas: readonly LeituraDeLayoutDaOrganizacao[],
): LayoutDeExtensao | null {
  const candidatos: LayoutDeExtensao[] = [];
  for (const linha of linhas) {
    const bruto = (linha.contribuicao as { layout?: unknown } | null)?.layout;
    if (bruto === undefined) continue;
    const contribuicao = esquemaDaContribuicaoDeLayout.safeParse(bruto);
    if (!contribuicao.success) continue;
    // A disposição que a organização escolheu tem de ser a que a extensão oferece.
    if (linha.configuracao.layout !== contribuicao.data.id) continue;
    candidatos.push(contribuicao.data.id);
  }
  return candidatos.length === 1 ? candidatos[0]! : null;
}

/**
 * A disposição que incide sobre UMA tela. Devolve `null` para tela não
 * escolhida pelo layout — quem chama continua no padrão do produto.
 */
export function disposicaoDaTela(
  layout: LayoutDeExtensao | null,
  tela: TelaDeLayout,
): LayoutDeExtensao | null {
  return layout !== null && TELA_DO_LAYOUT[layout] === tela ? layout : null;
}

/**
 * Normaliza UMA linha do select aninhado de `organization_extensions` para a
 * forma que `layoutAplicavel` entende, sem confiar no formato que o PostgREST
 * embute (objeto quando a FK é singular, array quando não).
 *
 * `null` = linha que não escolheu disposição — e quem não escolheu não pode,
 * por definição, alimentar um candidato.
 */
export function linhaBrutaDeLayout(linha: unknown): LeituraDeLayoutDaOrganizacao | null {
  if (typeof linha !== "object" || linha === null) return null;
  const r = linha as Record<string, unknown>;
  const config =
    r.configuration && typeof r.configuration === "object" && !Array.isArray(r.configuration)
      ? (r.configuration as Record<string, unknown>)
      : {};
  if (typeof config.layout !== "string") return null;

  const instalacoes = r.extension_installations;
  const instalacao = Array.isArray(instalacoes) ? instalacoes[0] : instalacoes;
  if (typeof instalacao !== "object" || instalacao === null) return null;
  const artefatos = (instalacao as Record<string, unknown>).extension_artifacts;
  const artefato = Array.isArray(artefatos) ? artefatos[0] : artefatos;
  if (typeof artefato !== "object" || artefato === null) return null;
  const manifest = (artefato as Record<string, unknown>).manifest;
  if (typeof manifest !== "object" || manifest === null) return null;

  return {
    configuracao: { layout: config.layout },
    contribuicao: (manifest as Record<string, unknown>).contributions,
  };
}
