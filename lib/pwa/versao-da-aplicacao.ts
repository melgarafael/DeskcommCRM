/**
 * Regras do aviso de versão nova (ADR-0006, D7). Puras: quem consulta o servidor
 * e quem mostra a faixa estão em `components/app/FaixaDeVersaoNova.tsx`.
 */

// X.Y.Z, com sufixo de pré-lançamento opcional (1.2.3-rc.1). Fora disso —
// "desconhecido", "dev", um hash de commit — a instalação não é de uma versão
// publicada e não há o que comparar.
const VERSAO_DE_RELEASE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function ehVersaoDeRelease(versao: unknown): versao is string {
  return typeof versao === "string" && VERSAO_DE_RELEASE.test(versao);
}

/**
 * Há versão nova quando as duas são de release e DIFERENTES. Diferente, não
 * "maior": voltar de versão (rollback) também troca o código que esta aba
 * carregou e deixa os pedaços dela sem par no servidor.
 */
export function haVersaoNova(carregada: unknown, atual: unknown): boolean {
  return ehVersaoDeRelease(carregada) && ehVersaoDeRelease(atual) && carregada !== atual;
}

const MENSAGENS_DE_PEDACO = [
  /Loading (CSS )?chunk [^\s]+ failed/i,
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  // Firefox: "error loading dynamically imported module".
  /error loading dynamically imported module/i,
  // Turbopack: "Failed to load chunk /_next/static/chunks/...".
  /Failed to load chunk/i,
];

/**
 * O pedaço do aplicativo que esta aba pediu não existe mais no servidor: o
 * sinal clássico de que o código carregado ficou para trás. Cobre o nome que o
 * Next/webpack dá ao erro e as mensagens dos navegadores para `import()`.
 */
export function ehErroDeChunk(motivo: unknown): boolean {
  if (typeof motivo !== "object" || motivo === null) return false;
  const { name, message } = motivo as { name?: unknown; message?: unknown };
  if (name === "ChunkLoadError") return true;
  return typeof message === "string" && MENSAGENS_DE_PEDACO.some((regra) => regra.test(message));
}
