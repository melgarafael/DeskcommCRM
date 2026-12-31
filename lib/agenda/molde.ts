/**
 * O molde de texto do tipo de agendamento: `{{chave}}` vira o dado do
 * compromisso.
 *
 * Existe UM substituto para todos os moldes do produto — o lembrete e a
 * entrega do Meet. Duas cópias da mesma regex divergem na primeira mudança, e a
 * que ficasse para trás trocaria variável por texto vazio sem ninguém ver.
 *
 * Chave desconhecida fica no texto DE PROPÓSITO: quem digitou `{{nome}}` num
 * molde de entrega precisa ver o erro na prévia, em vez de receber uma frase
 * manca sem saber por quê. O mesmo contrato de `aplicarMoldeDoLembrete`, que
 * agora delega para cá.
 */
export function aplicarMolde(molde: string, pecas: Record<string, string>): string {
  return molde.replace(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g, (literal, raw: string) => {
    const v = pecas[raw.toLowerCase()];
    return v === undefined ? literal : v;
  });
}
