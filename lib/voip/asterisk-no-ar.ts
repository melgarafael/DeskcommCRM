/**
 * O Asterisk desta instalação responde? Pergunta à ARI com a mesma credencial que o app já
 * usa para ligar. Nunca lança: sem variável, sem rede ou com senha errada, é `false`.
 */
const PRAZO_MS = 3_000;
/** Só o "sim" é guardado: um soluço da rede não pode esconder o telefone por mais tempo. */
const MEMO_MS = 30_000;
let noArAte = 0;

export async function asteriskNoAr(agora = Date.now()): Promise<boolean> {
  const { ARI_URL, ARI_USERNAME, ARI_PASSWORD } = process.env;
  if (!ARI_URL || !ARI_USERNAME || !ARI_PASSWORD) return false;
  if (noArAte > agora) return true;
  let noAr = false;
  try {
    const r = await fetch(`${ARI_URL}/ari/asterisk/ping`, {
      headers: { Authorization: `Basic ${Buffer.from(`${ARI_USERNAME}:${ARI_PASSWORD}`).toString("base64")}` },
      signal: AbortSignal.timeout(PRAZO_MS),
      cache: "no-store",
    });
    noAr = r.ok;
  } catch {
    noAr = false;
  }
  noArAte = noAr ? agora + MEMO_MS : 0;
  return noAr;
}
