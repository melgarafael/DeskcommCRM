export const limiteArquivo = 10 * 1024 * 1024;
export async function validarArquivo(arquivo: File) {
  if (!arquivo.size || arquivo.size > limiteArquivo) return false;
  const assinatura: Record<string, number[]> = {
    "application/pdf": [37, 80, 68, 70, 45],
    "image/png": [137, 80, 78, 71, 13, 10, 26, 10],
    "image/jpeg": [255, 216, 255],
  };
  const marca = Object.hasOwn(assinatura, arquivo.type) ? assinatura[arquivo.type] : null;
  if (!marca || arquivo.size <= marca.length) return false;
  const bytes = new Uint8Array(await arquivo.slice(0, marca.length).arrayBuffer());
  return marca.every((b, i) => bytes[i] === b);
}
