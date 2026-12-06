/**
 * ANTI-BANIMENTO da prospecção multi-inbox: as regras puras.
 *
 * Medido em produção (21/11/2026): todos os números mandavam o MESMO texto
 * ("Boa tarde, tudo bem? 😊") para desconhecidos, sem digitação antes, e 1 em
 * cada 5 envios ia para telefone sem WhatsApp. Os três são sinais clássicos de
 * disparo em massa — e o número caía no meio da prospecção.
 *
 * Aqui mora o que não depende de banco: variar a abertura da mensagem, o tempo
 * de "digitando…" e a decisão de pausar um número que começou a falhar.
 */

const ABERTURA = /^\s*(?:(?:bom\s+dia|boa\s+tarde|boa\s+noite|oi+|ol[aá]|opa|e\s*a[ií]|eai|hey)\b[\s,!.]*)(?:(?:tudo\s+(?:bem|certo|bom|tranquilo)|como\s+vai|como\s+(?:voc[eê]|vc)\s+est[aá])\s*[?!.]*)?\s*/i;
const EMOJI_NO_FIM = /\s*(\p{Extended_Pictographic}️?)+\s*$/u;

/** "Bom dia" / "Boa tarde" / "Boa noite" no fuso do canal. */
export function saudacaoDoHorario(agora: Date, fuso: string): string {
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: fuso, hour: "numeric", hourCycle: "h23" }).format(agora));
  return h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
}

function primeiroNome(nome: string | null | undefined): string | null {
  const n = (nome ?? "").trim().split(/\s+/)[0] ?? "";
  // Nome que é empresa, número ou sigla não entra na saudação ("Oi, LTDA").
  if (n.length < 2 || n.length > 20 || /\d/.test(n) || n === n.toUpperCase()) return null;
  return n[0]!.toUpperCase() + n.slice(1).toLowerCase();
}

/**
 * A mensagem começa com uma saudação curta ("Boa tarde, tudo bem? 😊")? Então a
 * abertura é sorteada entre várias formas naturais, no horário certo e com o
 * primeiro nome quando ele é confiável. O resto da mensagem fica como foi escrito.
 * Quem já escreveu variações (`{Oi|Olá}`) decide sozinho: nada muda.
 */
export function variarAbertura(texto: string, contexto: { nome?: string | null; agora: Date; fuso: string }, sortear: () => number = Math.random): string {
  if (/\{[^{}]*\|[^{}]*\}/.test(texto)) return texto;
  const m = texto.match(ABERTURA);
  if (!m || !m[0].trim()) return texto;
  const resto = texto.slice(m[0].length);
  const emojiOriginal = (resto.trim() ? null : texto.match(EMOJI_NO_FIM)?.[0]?.trim()) ?? null;
  const restoSemEmoji = resto.replace(EMOJI_NO_FIM, "").trim();
  const s = saudacaoDoHorario(contexto.agora, contexto.fuso);
  const nome = primeiroNome(contexto.nome);
  const escolha = <T,>(lista: readonly T[]): T => lista[Math.floor(sortear() * lista.length) % lista.length]!;
  const inicios = nome ? [`${s}, ${nome}`, `Oi, ${nome}`, `Olá, ${nome}`, `${s}, ${nome}!`, `Oi ${nome}`, s, `${s}!`, "Olá"] : [s, `${s}!`, "Oi", "Olá", `Oi, ${s.toLowerCase()}`];
  const perguntas = ["tudo bem?", "tudo certo?", "como vai?", "tudo bem por aí?", "como você está?", "tudo tranquilo?"];
  const emojis = ["😊", "🙂", "👋", "", ""];
  const inicio = escolha(inicios);
  const sep = inicio.endsWith("!") ? " " : ", ";
  const pergunta = escolha(perguntas);
  const emoji = emojiOriginal !== null ? escolha(emojis) : "";
  // Depois de "!", a pergunta começa com maiúscula ("Oi, Ana! Tudo bem?").
  const perguntaFinal = sep === " " ? pergunta[0]!.toUpperCase() + pergunta.slice(1) : pergunta;
  const abertura = `${inicio}${sep}${perguntaFinal}${emoji ? ` ${emoji}` : ""}`;
  return restoSemEmoji ? `${abertura}\n\n${restoSemEmoji}` : abertura;
}

/** Quanto tempo de "digitando…" antes de mandar (ms): proporcional ao texto, entre 2,5 s e 7 s. */
export function tempoDigitando(texto: string, sortear: () => number = Math.random): number {
  const base = 1800 + texto.length * 55;
  return Math.round(Math.max(2500, Math.min(7000, base)) * (0.85 + sortear() * 0.3));
}

/** Falhas de entrega seguidas, no dia, que tiram o número da prospecção até amanhã. */
export const FALHAS_PARA_PAUSAR_O_NUMERO = 3;

/**
 * Pausar o número hoje? Olha os últimos envios dele (mais recente primeiro): três
 * falhas de entrega seguidas indicam número restrito pelo WhatsApp — insistir é
 * o que transforma restrição em banimento.
 */
export function numeroDevePausar(ultimos: readonly { status: string; erro: string | null }[]): boolean {
  let seguidas = 0;
  for (const r of ultimos) {
    if (r.status === "failed" && (r.erro === "ack_error" || r.erro === "send_failed" || r.erro === "waha_error")) seguidas++;
    else if (r.status === "failed") continue;
    else break;
    if (seguidas >= FALHAS_PARA_PAUSAR_O_NUMERO) return true;
  }
  return false;
}

/**
 * Quantos PRIMEIROS CONTATOS por dia um número aguenta com segurança, pela idade
 * (dias desde que foi conectado). Mais conservador que o aquecimento geral do
 * número, porque falar com desconhecido é o que o WhatsApp mais vigia.
 */
export function metaRecomendada(idadeDias: number): number {
  if (idadeDias < 4) return 5;
  if (idadeDias < 8) return 10;
  if (idadeDias < 15) return 20;
  if (idadeDias < 31) return 35;
  return 50;
}
