/**
 * O servidor de videochamada DESTA INSTALAÇÃO — a tela por cima do `.env`.
 *
 * Existe porque o `.env` sozinho não dava saída a quem opera: quando o serviço
 * público do Jitsi caiu, toda sala abria em erro e a única forma de tirar o botão
 * da frente dos atendentes era editar um arquivo no servidor e recriar o
 * contêiner. Aqui quem administra desliga, ou troca o endereço, pela tela.
 *
 * Duas linhas em `platform_config`, com a regra de sempre ("o banco está acima
 * do `.env`"):
 *
 *   `VIDEOCHAMADA`      `ligado` | `desligado`. Sem linha = segue o endereço.
 *   `JITSI_SERVER_URL`  o endereço. Sem linha = o do `.env`.
 *
 * Nunca lança: roda no layout raiz. Banco fora do ar cai no `.env`, que é o que
 * valia antes desta tela existir.
 */
import { env } from "@/lib/env";
import { linhasDaInstalacao } from "@/lib/instalacao/config";

import { resolveServidorDeVideo } from "./jitsi";

export const CHAVE_DA_VIDEOCHAMADA = "VIDEOCHAMADA";
export const CHAVE_DO_ENDERECO = "JITSI_SERVER_URL";

export interface VideochamadaDaInstalacao {
  readonly ligada: boolean;
  /** O endereço em vigor, mesmo com a videochamada desligada. `null` = nenhum. */
  readonly endereco: string | null;
}

/** Layout raiz: uma leitura por documento. O memo tira o banco do caminho quente. */
const MEMO_MS = 30_000;
let memo: { valor: VideochamadaDaInstalacao; ate: number } | null = null;

export function esquecerVideochamada(): void {
  memo = null;
}

export async function videochamadaDaInstalacao(
  agora = Date.now(),
): Promise<VideochamadaDaInstalacao> {
  if (memo && memo.ate > agora) return memo.valor;
  const linhas = await linhasDaInstalacao([CHAVE_DA_VIDEOCHAMADA, CHAVE_DO_ENDERECO]);
  const doAmbiente = resolveServidorDeVideo(env.JITSI_SERVER_URL);
  // Falha de leitura não é memoizada: a próxima tela tenta de novo.
  if (linhas === "erro") return { ligada: doAmbiente !== null, endereco: doAmbiente };
  const endereco = linhas.has(CHAVE_DO_ENDERECO)
    ? resolveServidorDeVideo(linhas.get(CHAVE_DO_ENDERECO))
    : doAmbiente;
  const valor = {
    ligada: endereco !== null && linhas.get(CHAVE_DA_VIDEOCHAMADA) !== "desligado",
    endereco,
  };
  memo = { valor, ate: agora + MEMO_MS };
  return valor;
}

/** O que o navegador recebe: `""` esconde o botão, como sempre foi. */
export async function urlDeVideoParaONavegador(): Promise<string> {
  const { ligada, endereco } = await videochamadaDaInstalacao();
  return ligada ? (endereco ?? "") : "";
}

const PRAZO_MS = 2_500;

/**
 * O servidor abre sala? Pede a página de uma sala, que é o que o atendente vai
 * abrir: na queda de 12/2026 a página inicial respondia e a sala dava 502. Abrir
 * a página não cria sala nenhuma. Devolve só sim ou não.
 */
export async function servidorDeVideoResponde(endereco: string): Promise<boolean> {
  try {
    const r = await fetch(`${endereco}/verificacao`, {
      signal: AbortSignal.timeout(PRAZO_MS),
      redirect: "follow",
      cache: "no-store",
    });
    await r.body?.cancel();
    return r.ok;
  } catch {
    return false;
  }
}
