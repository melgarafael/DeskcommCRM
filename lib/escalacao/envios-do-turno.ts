/**
 * OS ENVIOS DO TURNO QUE PRODUZIU A PASSAGEM — o que o rastro PROVA (#6093).
 *
 * ═══ O defeito que este módulo fecha ═══
 *
 * O modelo escreveu uma resposta com preço, a cadeia `before_send` vetou antes do
 * envio (`semantic_promise` → código `promise_semantic`) e o cliente recebeu só
 * o aviso genérico de passagem. O cartão "Por que a IA passou para você" listava
 * as frases do `o_que_tentei` como já ditas — e quem assumiu a conversa
 * acreditou que o cliente já tinha preço e condições.
 *
 * O rastro do turno é a ÚNICA fonte que separa "dito ao cliente" de "tentado e
 * barrado": `agent_turn_traces.ferramentas` grava cada `send_message` com
 * `estado` (`ok`/`falhou`), o `erro` de ensino e o `codigo` da recusa. O cartão
 * não olhava para ele.
 *
 * Conta como envio toda ferramenta que fala com o cliente em `ENVIOS_AO_CLIENTE`
 * — não só o `send_message`: um turno que entregou um template ou o catálogo e
 * teve o texto vetado ENTREGOU algo, e contá-lo como "chegaram 0" barraria
 * também a tentativa que chegou.
 *
 * ═══ Duas regras ═══
 *
 *   1. **Sem rastro, nada muda.** `null` é "não medido", e o cartão segue byte a
 *      byte como antes. Um cartão que passasse a esconder tentativas por falta
 *      de dado trocaria uma mentira por outra.
 *   2. **Nada de texto livre virando tela.** O código só atravessa se tiver a
 *      forma de um código de gate (minúsculas, `_`); a frase só atravessa se o
 *      próprio veto a registrou (`frase suspeita: "…"`), truncada no teto — o
 *      `erro` do traço é texto de máquina, não prosa para quem atende.
 */

/** Um envio que a cadeia/entrega barrou — o cliente NÃO recebeu este texto. */
export interface VetoDoEnvio {
  /** Código do gate (`promise_semantic`, `commercial_requires_human`…). `null` quando o traço não trouxe um código utilizável. */
  codigo: string | null;
  /** A frase que o modelo tentou enviar, quando o veto a registrou. */
  frase: string | null;
}

/** O que o rastro do turno prova sobre os envios daquele turno. */
export interface EnviosDoTurno {
  /** Quantos envios (`send_message`, `send_template`, `present_catalog_items`) terminaram em `ok` — chegaram ao canal. */
  chegaram: number;
  /** Os envios barrados, na ordem do rastro. */
  vetos: VetoDoEnvio[];
}

/**
 * Janela de acoplamento entre a passagem e o turno que a produziu.
 *
 * A passagem NÃO guarda `job_id`: ela nasce dentro do turno e o traço fecha no
 * fim dele, então os dois `created_at` ficam a segundos de distância. Dez
 * minutos cobrem turno lento (retentativa de modelo, ferramenta demorada) sem
 * pescar o turno anterior de uma conversa ativa. Fora da janela o cartão fica
 * como era — na dúvida, não afirma.
 */
export const JANELA_DO_TURNO_MS = 10 * 60 * 1000;

/**
 * As ferramentas do turno que entregam conteúdo ao cliente — a lista de
 * `FERRAMENTAS_QUE_FALAM_COM_O_CLIENTE` (`lib/agent-engine/agent/fila-de-envio.ts`)
 * MENOS o `request_human_handoff`, de propósito: o aviso de passagem é justamente
 * o que o cliente da #6093 recebeu, e contá-lo como "chegou" esconderia o veto.
 * E MENOS `crm_solicitar_pagamento`: o sucesso dela inclui "a equipe confirma",
 * em que nada chegou ao cliente.
 */
const ENVIOS_AO_CLIENTE: ReadonlySet<unknown> = new Set([
  "send_message",
  "send_template",
  "present_catalog_items",
  "enviar_resposta_pronta",
]);

/** Teto da frase exibida. O `erro` do traço já vem truncado em 300 chars. */
const TETO_DA_FRASE = 280;

/**
 * Frase curta demais não serve para reconhecer a tentativa — casaria com
 * qualquer coisa ("sim", "ok"). Abaixo disto o veto continua visível, só não
 * filtra a lista.
 */
const MINIMO_PARA_CASAR = 12;

/** `frase suspeita: "…"` é o formato de `semantic.ts`; o resto do gate vem depois do travessão. */
const MARCA_DA_FRASE = /frase suspeita:\s*"([^"]+)"/;

/** Código de gate: minúsculas, dígitos e `_`. Prosa não passa. */
const CODIGO_PLAUSIVEL = /^[a-z][a-z0-9_]{2,59}$/;

function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() !== "" ? valor : null;
}

/** Minúsculas, sem acento e com espaço colapsado — a régua de comparação de texto do repo. */
function compactar(valor: string): string {
  return valor
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** A frase que o veto registrou, quando ele registrou alguma. */
export function fraseDoVeto(erro: unknown): string | null {
  const bruto = texto(erro);
  if (bruto === null) return null;
  const achado = MARCA_DA_FRASE.exec(bruto);
  const frase = achado?.[1]?.trim() ?? "";
  if (frase === "") return null;
  return frase.slice(0, TETO_DA_FRASE);
}

/**
 * Lê as `ferramentas` do rastro e devolve o que se sabe sobre os envios.
 *
 * `null` quando o valor não é uma lista: ausência de rastro, não "zero envios".
 * Lista vazia é medição — o turno não chamou ferramenta nenhuma.
 */
export function lerEnviosDoTurno(ferramentas: unknown): EnviosDoTurno | null {
  if (!Array.isArray(ferramentas)) return null;
  let chegaram = 0;
  const vetos: VetoDoEnvio[] = [];
  for (const item of ferramentas) {
    if (typeof item !== "object" || item === null) continue;
    const chamada = item as { nome?: unknown; estado?: unknown; erro?: unknown; codigo?: unknown };
    if (!ENVIOS_AO_CLIENTE.has(chamada.nome)) continue;
    if (chamada.estado === "ok") {
      chegaram += 1;
      continue;
    }
    if (chamada.estado !== "falhou") continue;
    const codigoBruto = chamada.codigo;
    const codigo =
      typeof codigoBruto === "string" && CODIGO_PLAUSIVEL.test(codigoBruto) ? codigoBruto : null;
    vetos.push({ codigo, frase: fraseDoVeto(chamada.erro) });
  }
  return { chegaram, vetos };
}

/**
 * A tentativa declarada pelo modelo É o texto que a cadeia barrou?
 *
 * Compara pelo texto do veto, e só pega quando o modelo COPIou a frase no
 * `o_que_tentei`. Paráfrase não casa — e não é aqui que ela precisa casar: o
 * rastro da #6093 mostra o modelo reescrevendo a frase barrada no `o_que_tentei`
 * ("retorno gratuito em 15 dias com ajuste incluso") e citando na mesma tentativa
 * um trecho que o veto nem mencionava (o preço). Conferir item a item é frágil
 * por construção; o caso inteiro do turno é barrado por `turnoTeveVetoSemEnvio`.
 */
export function tentativaFoiVetada(oQue: string, vetos: readonly VetoDoEnvio[]): boolean {
  const alvo = compactar(oQue);
  if (alvo.length < MINIMO_PARA_CASAR) return false;
  return vetos.some((veto) => {
    if (veto.frase === null) return false;
    const frase = compactar(veto.frase);
    if (frase.length < MINIMO_PARA_CASAR) return false;
    return alvo.includes(frase) || frase.includes(alvo);
  });
}

/**
 * O turno teve envio barrado e NENHUMA mensagem chegou ao cliente?
 *
 * Quando isto é verdade, o `o_que_tentei` daquela passagem é narrativa de um
 * turno que não entregou nada: nenhuma das tentativas pode ser contada como já
 * dita, e marcar o item só porque ele copia (ou não) a "frase suspeita" do veto
 * deixa passar a paráfrase e o trecho da mesma mensagem que o veto não citou.
 */
export function turnoTeveVetoSemEnvio(envios: EnviosDoTurno | null): boolean {
  return envios !== null && envios.chegaram === 0 && envios.vetos.length > 0;
}

/**
 * Qual rastro pertence à passagem: o mais próximo no tempo, dentro da janela.
 *
 * Troca de plano é O(n·m) com n passagens (≤ 20 na rota) e m traços (≤ 20), e
 * evita uma coluna nova em `passagens_de_atendimento` só para guardar `job_id`.
 */
export function ferramentasDoTurnoDaPassagem(
  criadoEm: string,
  tracos: readonly { created_at: string; ferramentas: unknown }[],
): unknown | null {
  const alvo = Date.parse(criadoEm);
  if (!Number.isFinite(alvo)) return null;
  let melhor: { distancia: number; ferramentas: unknown } | null = null;
  for (const traco of tracos) {
    const quando = Date.parse(traco.created_at);
    if (!Number.isFinite(quando)) continue;
    const distancia = Math.abs(quando - alvo);
    if (distancia > JANELA_DO_TURNO_MS) continue;
    if (melhor === null || distancia < melhor.distancia) {
      melhor = { distancia, ferramentas: traco.ferramentas };
    }
  }
  return melhor?.ferramentas ?? null;
}
