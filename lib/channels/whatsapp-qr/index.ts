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

/** Nomes neutros para consumidores fora de `lib/channels/` (rotas e tela). */
export {
  conectarFzapGerenciado as conectarGerenciado,
  conectarFzapManual as conectarManual,
  desconectarFzap as desconectar,
  estadoDasConexoesFzap as estadoDasConexoes,
  limparWebhookFzapDaConexao as limparWebhookDaConexao,
  reconectarFzap as reconectar,
  statusVivoFzap as statusVivo,
} from "../fzap/connect";
