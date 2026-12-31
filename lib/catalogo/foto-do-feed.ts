import { createHash } from "node:crypto";

/**
 * O NOME DA FOTO DO FEED SAI DA URL — é assim que a rodada seguinte a reconhece
 * (#5604).
 *
 * O banco guarda CAMINHOS do bucket (`<org>/<produto>/<uuid>.<ext>`) e o feed
 * manda URLs. Com o `<uuid>` aleatório, nada no caminho dizia de que URL a foto
 * veio, e o planner comparava URL com caminho: o feed sem mudança nenhuma
 * baixava e gravava as mesmas fotos de novo a cada sincronização.
 *
 * O `<uuid>` da foto do feed é derivado da URL (SHA-256, no formato de um UUID
 * v5), então continua passando por `fotoPertenceAoProduto` e não precisa de
 * coluna nova para lembrar a origem. Foto que o feed não gravou (a da tela, a
 * de antes deste conserto) simplesmente não casa, e o feed a substitui uma vez.
 *
 * Limite conhecido: a MESMA URL servindo outra imagem não é percebida — a URL é
 * a identidade da foto.
 */
export function nomeDaFotoDoFeed(url: string): string {
  const h = createHash("sha256").update(url).digest("hex");
  const variante = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variante}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** O `<uuid>` de um caminho `<org>/<produto>/<uuid>.<ext>`. */
function nomeDoCaminho(caminho: string): string {
  const arquivo = caminho.slice(caminho.lastIndexOf("/") + 1);
  const ponto = arquivo.lastIndexOf(".");
  return ponto < 0 ? arquivo : arquivo.slice(0, ponto);
}

/** O caminho já gravado que veio desta URL, ou `null`. */
export function caminhoJaGuardado(caminhos: readonly string[] | null, url: string): string | null {
  const nome = nomeDaFotoDoFeed(url);
  return (caminhos ?? []).find((caminho) => nomeDoCaminho(caminho) === nome) ?? null;
}

/** As fotos gravadas são EXATAMENTE as destas URLs, nesta ordem? */
export function mesmasFotosDoFeed(caminhos: readonly string[] | null, urls: readonly string[]): boolean {
  const atuais = caminhos ?? [];
  return atuais.length === urls.length && urls.every((url, i) => nomeDoCaminho(atuais[i]!) === nomeDaFotoDoFeed(url));
}
