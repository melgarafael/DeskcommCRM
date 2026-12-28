/**
 * As cores da janela do chat a partir da COR DE FUNDO escolhida pela organização.
 *
 * Quem escolhe o fundo não escolhe a cor da letra: ela sai daqui, calculada contra o fundo, para
 * que nenhum fundo deixe a conversa ilegível. Vale para o texto, o texto secundário (hora, aviso
 * de privacidade), o balão de quem atende, as bordas, a mensagem de erro e o anel de foco.
 *
 * Função pura, sem env nem banco: a rota a usa no servidor e a tela de Conexões, na prévia.
 */
import { escolheAFrente, PISOS, razaoDeContraste } from "@/lib/branding/contraste";

export interface PaletaDaJanela {
  fundo: string;
  texto: string;
  suave: string;
  borda: string;
  bordaDoCampo: string;
  balao: string;
  balaoTexto: string;
  balaoSuave: string;
  erro: string;
  /** Anel de foco. `null` = a cor de destaque do chat. */
  foco: string | null;
  esquema: "light" | "dark";
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** A janela sem cor de fundo escolhida: a aparência de sempre. */
export const PALETA_PADRAO: PaletaDaJanela = {
  fundo: "#ffffff",
  texto: "#1f2937",
  suave: "#4b5563",
  borda: "#e5e7eb",
  bordaDoCampo: "#d1d5db",
  balao: "#f3f4f6",
  balaoTexto: "#1f2937",
  balaoSuave: "#4b5563",
  erro: "#b91c1c",
  foco: null,
  esquema: "light",
};

/** `peso` de `b` sobre `a`, canal a canal (0 = só `a`, 1 = só `b`). */
function misturar(a: string, b: string, peso: number): string {
  const canal = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2]
    .map((i) => Math.round(canal(a, i) * (1 - peso) + canal(b, i) * peso))
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** O tom mais apagado da frente que ainda passa no piso de texto sobre `fundo`. */
function suaveSobre(fundo: string): string {
  const frente = escolheAFrente(fundo);
  for (const peso of [0.7, 0.8, 0.9]) {
    const tom = misturar(fundo, frente, peso);
    if (razaoDeContraste(tom, fundo) >= PISOS.texto) return tom;
  }
  return frente;
}

/** `fundo` ausente ou fora de `#rrggbb`: a paleta padrão. `destaque` é a cor do botão e do cabeçalho. */
export function paletaDaJanela(fundo: string | null | undefined, destaque: string): PaletaDaJanela {
  if (!fundo || !HEX.test(fundo)) return PALETA_PADRAO;
  const texto = escolheAFrente(fundo);
  const balao = misturar(fundo, texto, 0.1);
  const erro = ["#b91c1c", "#fca5a5"].find((c) => razaoDeContraste(c, fundo) >= PISOS.texto);
  return {
    fundo,
    texto,
    suave: suaveSobre(fundo),
    borda: misturar(fundo, texto, 0.18),
    bordaDoCampo: misturar(fundo, texto, 0.4),
    balao,
    balaoTexto: escolheAFrente(balao),
    balaoSuave: suaveSobre(balao),
    erro: erro ?? texto,
    foco: razaoDeContraste(destaque, fundo) >= PISOS.componente ? null : texto,
    esquema: texto === "#ffffff" ? "dark" : "light",
  };
}

/** As variáveis CSS que a folha da janela lê. */
export function variaveisDaPaleta(p: PaletaDaJanela): string {
  return [
    `--fundo: ${p.fundo}`,
    `--texto: ${p.texto}`,
    `--suave: ${p.suave}`,
    `--borda: ${p.borda}`,
    `--borda-campo: ${p.bordaDoCampo}`,
    `--balao: ${p.balao}`,
    `--balao-texto: ${p.balaoTexto}`,
    `--balao-suave: ${p.balaoSuave}`,
    `--erro: ${p.erro}`,
    ...(p.foco ? [`--foco: ${p.foco}`] : []),
    `color-scheme: ${p.esquema}`,
  ].join("; ");
}
