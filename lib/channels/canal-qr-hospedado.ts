/**
 * Nome neutro para o interruptor do canal por QR em provedor hospedado (#4917).
 *
 * `lib/recursos-opcionais/estado.ts` e `catalogo.ts` não podem nomear provider
 * fora de `lib/channels/` (doutrina de restrição de canal, `lint:channels`).
 * Este arquivo existe só para eles lerem o módulo sem repetir a grafia do
 * fornecedor; a implementação mora em `./uazapi/credentials`.
 */
export {
  canalUazapiLigado as canalQrHospedadoLigado,
  UAZAPI_PRIVACY_NOTE as NOTA_DE_PRIVACIDADE_DO_CANAL_QR_HOSPEDADO,
} from "./uazapi/credentials";
