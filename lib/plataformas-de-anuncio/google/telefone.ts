/**
 * O telefone do contato no formato que o Google casa: E.164 (`+` e só dígitos,
 * com o código do país) e SHA-256 em hexadecimal minúsculo.
 *
 * O número vem de `contacts.phone_number`, que para o WhatsApp é o JID sem o
 * sufixo — já internacional. Número curto demais para ser E.164 (menos de 8
 * dígitos) ou longo demais (mais de 15) não vira identificador: mandar lixo
 * criptografado só piora a taxa de correspondência que se quer melhorar.
 *
 * A regra e o cálculo moram em `../identificadores` (#5391), junto dos outros
 * identificadores do contato. Este arquivo continua sendo a porta do Google:
 * quem importava daqui não muda uma linha.
 */
import { sha256Hex, telefoneE164 } from "../identificadores";

export { telefoneE164 };

export function telefoneCriptografado(telefone: string | null | undefined): string | null {
  const e164 = telefoneE164(telefone);
  return e164 ? sha256Hex(e164) : null;
}
