export const ROTULO_DO_CANAL = "FZAP";
export const PROVEDOR_DO_CANAL_WHATSAPP_QR = "fzap";
export {
  conectarFzapManual,
  conectarFzapGerenciado,
  desconectarFzap,
  estadoDasConexoesFzap,
  limparWebhookFzapDaConexao,
  listarConexoesFzap,
  modoGerenciadoFzap,
  mapearStatusFzap,
  reconectarFzap,
  statusVivoFzap,
  type ConexaoFzapNaTela,
  type ResultadoConexaoFzap,
} from "../fzap/connect";
