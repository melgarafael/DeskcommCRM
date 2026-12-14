/**
 * A cor do texto (e do ícone) que fica SOBRE a cor secundária da janela e sobre a cor da bolha.
 *
 * O padrão é o cálculo de contraste (`melhorFrenteSobre`), que escolhe entre claro e escuro pelo
 * que se lê melhor. Há marca cujo manual pede texto branco sobre uma cor em que o cálculo
 * escolheria preto (um verde médio, por exemplo). Para esses casos o tema tem `texto_sobre_cor`:
 * `claro` ou `escuro` valem no lugar do cálculo. A tela de configuração avisa quando a escolha
 * fica abaixo de 4,5:1, mas não impede: a decisão é de quem responde pela marca.
 *
 * Módulo puro (sem `env`): a tela de configuração também importa daqui.
 */
import { melhorFrenteSobre, razaoDeContraste } from "@/lib/branding/contraste";

export const ESCOLHAS_DE_TEXTO_SOBRE_COR = ["automatico", "claro", "escuro"] as const;

export type TextoSobreCor = (typeof ESCOLHAS_DE_TEXTO_SOBRE_COR)[number];

export const TEXTO_CLARO = "#ffffff";
export const TEXTO_ESCURO = "#15203b";

/** O contraste mínimo de texto comum (WCAG AA). Abaixo disso, a tela avisa. */
export const CONTRASTE_MINIMO = 4.5;

/** A escolha fixa do tema, ou `null` quando vale o cálculo (ausente, `automatico` ou valor estranho). */
export function textoFixoSobreCor(escolha: unknown): string | null {
  if (escolha === "claro") return TEXTO_CLARO;
  if (escolha === "escuro") return TEXTO_ESCURO;
  return null;
}

/** A cor do texto sobre `cor`: a escolha do tema, ou o cálculo de contraste. */
export function textoSobreCor(cor: string, escolha: unknown): string {
  return textoFixoSobreCor(escolha) ?? melhorFrenteSobre(cor);
}

/** A escolha fixa fica abaixo do contraste mínimo sobre `cor`? No automático, nunca avisa. */
export function escolhaComPoucoContraste(cor: string, escolha: unknown): boolean {
  const fixo = textoFixoSobreCor(escolha);
  return fixo !== null && razaoDeContraste(cor, fixo) < CONTRASTE_MINIMO;
}
