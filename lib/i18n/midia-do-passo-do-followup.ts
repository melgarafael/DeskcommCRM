/**
 * Textos do ARQUIVO ANEXADO NO PRÓPRIO PASSO do follow-up (#5277, item 1):
 * o campo da tela (`ActionForm.tsx`), a rota de upload
 * (`app/api/v1/ai/followup-flows/midia/route.ts`) e as recusas do envio
 * (`lib/followup/midia-do-passo.ts`).
 *
 * Num arquivo próprio pelo mesmo motivo de `prospeccao-arquivo-da-abordagem.ts`:
 * não disputar linha com o resto do follow-up no dicionário, e manter as frases
 * do upload — que a rota devolve e a tela mostra — no MESMO lugar, já que
 * `traduzir()` lê este mesmo dicionário.
 */
export const TEXTOS_MIDIA_DO_PASSO_DO_FOLLOWUP = {
  "Prévia do arquivo anexado": { es: "Vista previa del archivo adjunto" },
  "Remover anexo": { es: "Quitar adjunto" },
  "ou cole o link de um arquivo que já está publicado": {
    es: "o pega el enlace de un archivo que ya está publicado",
  },
  "Arquivo não encontrado.": { es: "Archivo no encontrado." },
  "O arquivo passa do limite de 50 MB do passo do follow-up.": {
    es: "El archivo supera el límite de 50 MB del paso del seguimiento.",
  },
  "Escolha o arquivo que vai junto deste passo.": {
    es: "Elige el archivo que va con este paso.",
  },
  "O arquivo precisa ter uma extensão (por exemplo .png, .mp4 ou .pdf).": {
    es: "El archivo debe tener una extensión (por ejemplo .png, .mp4 o .pdf).",
  },
  "O arquivo precisa ter uma extensão conhecida.": {
    es: "El archivo debe tener una extensión conocida.",
  },
  "Não foi possível guardar o arquivo do passo.": {
    es: "No se pudo guardar el archivo del paso.",
  },
  "O arquivo passa do tamanho máximo aceito para este tipo: imagem até 5 MB, áudio e vídeo até 16 MB e documento até 50 MB.":
    {
      es: "El archivo supera el tamaño máximo aceptado para este tipo: imagen hasta 5 MB, audio y video hasta 16 MB y documento hasta 50 MB.",
    },
  "O arquivo anexado a este passo não está mais no Storage desta instalação — o texto não sai sozinho no lugar dele. Anexe o arquivo de novo no passo.":
    {
      es: "El archivo adjunto a este paso ya no está en el Storage de esta instalación: el texto no sale solo en su lugar. Adjunta el archivo de nuevo en el paso.",
    },
  "O arquivo anexado a este passo não pertence a esta empresa. Anexe o arquivo de novo no passo.":
    {
      es: "El archivo adjunto a este paso no pertenece a esta empresa. Adjunta el archivo de nuevo en el paso.",
    },
  "O arquivo anexado a este passo está gravado num formato que o envio não consegue ler. Anexe o arquivo de novo no passo.":
    {
      es: "El archivo adjunto a este paso está guardado en un formato que el envío no puede leer. Adjunta el archivo de nuevo en el paso.",
    },
};
