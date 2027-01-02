/**
 * A RESPOSTA QUE O SISTEMA DA EMPRESA JÁ ENTREGOU PRONTA SAI COMO VEIO.
 *
 * Uma ferramenta externa pode devolver a mensagem inteira e a imagem dela, no campo
 * `resposta_pronta: { texto, imagem, imagem_pendente }`. Se o texto passa pelo modelo como dado
 * comum, ele resume, muda número ou corta em bolhas, e a imagem não sai. Aqui o turno GUARDA a
 * resposta: o modelo só fica sabendo que ela existe e pede o envio por `enviar_resposta_pronta`,
 * sem argumento de texto.
 *
 * O envio continua sendo o `send_message` do turno, com a cadeia de travas inteira (parada,
 * LGPD, ritmo, restrição comercial, promessa). Este módulo não toca em canal nem em banco.
 *
 * Só vale para a ferramenta que o administrador marcou como "Resposta pronta" no agente
 * (`lib/mcp/servidor-externo/ids.ts`). Nenhum nome de ferramenta ou de servidor mora aqui, e
 * nada vem ligado de fábrica.
 */
import { z } from 'zod';

import { formatoDeImagemPorUrl } from './imagem-por-url';

export const ENVIAR_RESPOSTA_PRONTA = 'enviar_resposta_pronta';

/** O WhatsApp aceita bem mais num texto só, mas 4096 vale em todos os canais oficiais. */
export const LIMITE_DO_TEXTO_DA_RESPOSTA = 4096;

/** A definição que o modelo vê. Entra no turno só quando há ferramenta marcada. */
export const DEFINICAO_DO_ENVIO_DA_RESPOSTA = {
  description:
    'Envia ao cliente a resposta que o sistema da empresa montou neste turno: a mensagem completa e, em seguida, a ' +
    'imagem. Use depois da consulta da resposta, quando for a hora de apresentar. O texto sai exatamente como foi montado.',
  inputSchema: z.object({
    cliente_pediu_de_novo: z
      .boolean()
      .optional()
      .describe('true só se o cliente pediu para receber outra vez uma resposta que já recebeu.'),
  }),
};

type Executa = (...args: never[]) => unknown;
type Campos = Record<string, unknown>;
type EnvioDaResposta = { body: string; imagem_url?: string };

interface Resposta {
  texto: string;
  /** Resolve no endereço validado, ou `null` quando a resposta sai só com o texto. */
  imagem: Promise<string | null>;
  jaEnviada: boolean;
  /** Valores em reais dos outros textos da mesma consulta, como o detalhamento do total. */
  valoresDoDetalhe: ReadonlySet<string>;
}

const objeto = (v: unknown): Campos | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Campos) : null;

/** O resultado do servidor externo é `{ texto, dados }`; sem `dados`, o JSON pode vir no texto. */
function dadosDe(resultado: unknown): Campos | null {
  const r = objeto(resultado);
  if (!r || r.error !== undefined) return null;
  const dados = objeto(r.dados);
  if (dados) return dados;
  if (typeof r.texto !== 'string') return null;
  try {
    return objeto(JSON.parse(r.texto));
  } catch {
    return null;
  }
}

/** O campo combinado, só quando traz texto: sem texto não há resposta pronta. */
function respostaDe(dados: Campos | null): { texto: string; imagem: string; pendente: boolean } | null {
  const r = objeto(dados?.resposta_pronta);
  if (!r || typeof r.texto !== 'string' || r.texto.trim() === '') return null;
  return {
    texto: r.texto,
    imagem: typeof r.imagem === 'string' ? r.imagem.trim() : '',
    pendente: r.imagem_pendente === true,
  };
}

/** O resultado sem o link assinado: é o que pode seguir para a conferência de promessa. */
export function semEnderecoDaImagem(resultado: unknown): unknown {
  const r = objeto(resultado);
  const url = respostaDe(dadosDe(resultado))?.imagem ?? '';
  if (!r || url === '') return resultado;
  // Em qualquer campo: o servidor pode repetir o endereço fora de `resposta_pronta`.
  const limpar = (v: unknown): unknown => {
    if (typeof v === 'string') return v.split(url).join('');
    if (Array.isArray(v)) return v.map(limpar);
    const o = objeto(v);
    return o ? Object.fromEntries(Object.entries(o).map(([k, x]) => [k, limpar(x)])) : v;
  };
  return limpar(r);
}

/** Cada parte já está em alguma mensagem enviada? */
export const chegaramTodas = (partes: readonly string[], corpos: readonly (string | null | undefined)[]): boolean =>
  partes.every((parte) => corpos.some((corpo) => (corpo ?? '').includes(parte)));

/** Instante em que a assinatura vence, quando ela é um JWT. `null` = não dá para saber daqui. */
function venceEm(token: string): number | null {
  try {
    const corpo = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return typeof corpo.exp === 'number' ? corpo.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * O endereço é um PNG por https, assinado e ainda válido? Sem rede: o conteúdo e o destino são
 * conferidos por `baixarImagemSegura`, na hora do envio. O motivo nunca leva o endereço.
 */
export function enderecoDaImagemDaResposta(
  bruta: string,
  agora: number,
): { ok: true } | { ok: false; motivo: string } {
  let url: URL;
  try {
    url = new URL(bruta);
  } catch {
    return { ok: false, motivo: 'url_invalida' };
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '')
    return { ok: false, motivo: 'url_invalida' };
  const formato = formatoDeImagemPorUrl(bruta);
  if (!formato.ok || formato.mime !== 'image/png') return { ok: false, motivo: 'nao_e_png' };
  const token = url.searchParams.get('token');
  if (!token) return { ok: false, motivo: 'sem_assinatura' };
  const vence = venceEm(token);
  if (vence !== null && vence <= agora) return { ok: false, motivo: 'link_vencido' };
  return { ok: true };
}

/** Uma mensagem só. Acima do limite, divide entre parágrafos e nunca dentro de um. */
export function partesDaResposta(texto: string, limite = LIMITE_DO_TEXTO_DA_RESPOSTA): string[] {
  if (texto.length <= limite) return [texto];
  const partes: string[] = [];
  for (const paragrafo of texto.split('\n\n')) {
    const ultima = partes.at(-1);
    if (ultima !== undefined && ultima.length + 2 + paragrafo.length <= limite)
      partes[partes.length - 1] = `${ultima}\n\n${paragrafo}`;
    else partes.push(paragrafo);
  }
  return partes;
}

const VALOR_EM_REAIS = /R\$\s*(\d[\d.,]*)/g;
/** Os valores em reais do texto, em centavos: `R$9.600` e `R$ 9.600,00` são o mesmo. */
function valoresEmReais(texto: string): string[] {
  return [...texto.matchAll(VALOR_EM_REAIS)].map(([, bruto = '']) => {
    const [, inteiro = '', centavos = ''] = /^([\d.]*?)(?:,(\d{1,2}))?[.,]*$/.exec(bruto) ?? [];
    return `${inteiro.replace(/\D/g, '')}${centavos.padEnd(2, '0')}`;
  });
}

/** Os textos com valor em reais, em qualquer profundidade dos dados. */
function textosComValor(v: unknown): string[] {
  if (typeof v === 'string') return valoresEmReais(v).length > 0 ? [v] : [];
  if (typeof v !== 'object' || v === null) return [];
  return Object.values(v).flatMap(textosComValor);
}

const recusa = (code: string, message: string) => ({ ok: false as const, error: { code, message } });

export interface OpcoesDaResposta {
  /**
   * A conversa já recebeu TODAS estas partes? Vêm como são enviadas: um texto acima do limite sai
   * dividido, e procurá-lo inteiro nunca acharia. Falha de leitura conta como não.
   */
  jaEnviadas: (partes: string[]) => Promise<boolean>;
  /** Registra o endereço validado como visto numa ferramenta deste turno. */
  autorizarImagem: (url: string) => void;
  /** O texto da resposta é dado consultado no sistema da empresa: dá lastro aos valores. */
  aoReceber: (texto: string) => void;
  avisar: (mensagem: string, campos: Record<string, unknown>) => void;
  agora: () => number;
}

/** O estado da resposta de UM turno. */
export function criarRespostaProntaDoTurno(o: OpcoesDaResposta) {
  let resposta: Resposta | null = null;
  let recusasDeValor = 0;
  const enviadasNoTurno = new Set<string>();
  const consultas = new Map<string, Promise<unknown>>();

  function conferirImagem(url: string): string | null {
    if (url === '') return null;
    const conferida = enderecoDaImagemDaResposta(url, o.agora());
    if (!conferida.ok) {
      o.avisar('resposta pronta: imagem recusada, sai só o texto', { motivo: conferida.motivo });
      return null;
    }
    o.autorizarImagem(url);
    return url;
  }

  /** A imagem que não ficou pronta a tempo: uma segunda consulta, em paralelo com o modelo. */
  async function buscarImagemPendente(texto: string, consultar: () => Promise<unknown>) {
    try {
      const nova = respostaDe(dadosDe(await consultar()));
      const url = nova?.texto === texto ? conferirImagem(nova.imagem) : null;
      if (url === null) o.avisar('resposta pronta: imagem não ficou pronta, sai só o texto', { motivo: 'imagem_pendente' });
      return url;
    } catch {
      o.avisar('resposta pronta: imagem não ficou pronta, sai só o texto', { motivo: 'consulta_falhou' });
      return null;
    }
  }

  async function receber(resultado: unknown, consultar: () => Promise<unknown>): Promise<unknown> {
    const dados = dadosDe(resultado);
    const recebida = respostaDe(dados);
    if (dados === null || recebida === null) return resultado;
    const { texto, pendente } = recebida;
    const pronta = conferirImagem(recebida.imagem);
    const imagem =
      pronta === null && pendente
        ? buscarImagemPendente(texto, consultar)
        : Promise.resolve(pronta);
    const jaEnviada = enviadasNoTurno.has(texto) || (await o.jaEnviadas(partesDaResposta(texto)).catch(() => false));
    // Sem o texto nem o endereço: o que o modelo não vê, ele não reescreve nem grava no rastro.
    // Vale também para outro campo que repita um dos dois.
    const resto = Object.fromEntries(
      Object.entries(dados).filter(
        ([campo, v]) => campo !== 'resposta_pronta' && v !== texto && (v !== recebida.imagem || v === ''),
      ),
    );
    const detalhes = textosComValor(resto);
    resposta = { texto, imagem, jaEnviada, valoresDoDetalhe: new Set(detalhes.flatMap(valoresEmReais)) };
    for (const t of [texto, ...detalhes]) o.aoReceber(t);
    return {
      dados: {
        ...resto,
        resposta_guardada: true,
        com_imagem: pronta !== null || pendente,
        ja_enviada: jaEnviada,
        como_enviar: (jaEnviada
          ? 'O cliente JÁ recebeu esta mesma resposta nesta conversa e nada mudou. Não envie de novo nem repita os valores: ' +
            'siga a conversa. Só se ele pedir para receber outra vez, chame enviar_resposta_pronta com cliente_pediu_de_novo.'
          : 'A mensagem completa e a imagem estão guardadas. Para apresentar, chame enviar_resposta_pronta: ela sai igual ao ' +
            'que o sistema montou. Não escreva valores nem resuma a resposta em send_message; antes dela cabe uma frase ' +
            'curta sem valores, e depois só uma pergunta de fechamento.') +
          (detalhes.length > 0
            ? ' Se o cliente pediu um detalhe dos valores que está nestes dados, com a resposta já recebida mande por ' +
              'send_message o texto do detalhe como veio, sem calcular, dividir nem mudar valores.'
            : ''),
      },
    };
  }

  /** Chama `enviar` com a resposta guardada, exatamente como veio. */
  async function mandar(enviar: Executa, extras: unknown[]): Promise<unknown> {
    const atual = resposta;
    if (atual === null)
      return recusa('sem_resposta_pronta', 'Não há resposta pronta neste turno. Consulte a resposta antes de enviar.');
    let imagem = await atual.imagem;
    if (imagem !== null) {
      const conferida = enderecoDaImagemDaResposta(imagem, o.agora());
      if (!conferida.ok) {
        o.avisar('resposta pronta: imagem recusada, sai só o texto', { motivo: conferida.motivo });
        imagem = null;
      }
    }
    const args: EnvioDaResposta = { body: atual.texto, ...(imagem !== null ? { imagem_url: imagem } : {}) };
    const resultado = await (enviar as (...a: unknown[]) => unknown)(args, ...extras);
    if (objeto(resultado)?.ok === true) {
      enviadasNoTurno.add(atual.texto);
      atual.jaEnviada = true;
    }
    return resultado;
  }

  return {
    /** O corpo é, letra por letra, a resposta guardada: nenhuma etapa de formato mexe nele. */
    ehTextoDaResposta: (corpo: string) => resposta !== null && corpo === resposta.texto,

    /** A consulta da resposta: guarda o que veio e poupa a repetição igual no mesmo turno. */
    envolverConsulta:
      <F extends Executa>(executar: F) =>
      (...args: Parameters<F>): Promise<unknown> => {
        const chave = JSON.stringify(args[0] ?? {});
        const anterior = consultas.get(chave);
        if (anterior) return anterior;
        const consultar = async () => executar(...args);
        const consulta = consultar().then((r) => {
          if (dadosDe(r) === null) consultas.delete(chave);
          return receber(r, consultar);
        });
        consultas.set(chave, consulta);
        consulta.catch(() => consultas.delete(chave));
        return consulta;
      },

    /** O `execute` de `enviar_resposta_pronta`. */
    criarEnvio:
      (enviar: Executa) =>
      async (args?: unknown, ...extras: unknown[]): Promise<unknown> => {
        if (resposta?.jaEnviada === true && objeto(args)?.cliente_pediu_de_novo !== true)
          return recusa(
            'resposta_ja_enviada',
            'O cliente já recebeu esta resposta. Não envie de novo: siga a conversa ou encerre o turno.',
          );
        return mandar(enviar, extras);
      },

    /**
     * O `send_message` comum, num turno com resposta: valor em reais só sai pela resposta. Com ela já
     * recebida, passam também os valores do detalhe que veio na mesma consulta. Na segunda
     * tentativa quem sai é a própria resposta, para o cliente não ficar sem resposta.
     */
    guardarFala:
      (enviar: Executa) =>
      async (args: unknown, ...extras: unknown[]): Promise<unknown> => {
        const seguir = () => (enviar as (...a: unknown[]) => unknown)(args, ...extras);
        if (resposta === null) return seguir();
        const corpo = objeto(args)?.body;
        const valores = typeof corpo === 'string' ? valoresEmReais(corpo) : [];
        if (valores.length === 0) return seguir();
        if (resposta.jaEnviada) {
          const { valoresDoDetalhe } = resposta;
          const daResposta = new Set(valoresEmReais(resposta.texto));
          const conhecidos = valores.every((v) => daResposta.has(v) || valoresDoDetalhe.has(v));
          // Logo depois da resposta, só o que ela ainda não disse: o resto seria repetição.
          const acrescenta = valores.some((v) => !daResposta.has(v));
          if (conhecidos && (acrescenta || !enviadasNoTurno.has(resposta.texto))) return seguir();
        }
        recusasDeValor += 1;
        if (!resposta.jaEnviada && recusasDeValor >= 2) {
          const resultado = await mandar(enviar, extras);
          return objeto(resultado)?.ok === true
            ? {
                ...(resultado as Campos),
                resposta_enviada: true,
                orientacao: 'O seu texto não saiu: no lugar dele o cliente recebeu a resposta completa. Não repita valores.',
              }
            : resultado;
        }
        return recusa(
          'valor_fora_da_resposta',
          resposta.jaEnviada
            ? 'O cliente já tem os valores na resposta. Nada foi enviado: mande só a pergunta de fechamento, sem valores.'
            : 'Valores da resposta não saem em texto seu. Nada foi enviado: chame enviar_resposta_pronta.',
        );
      },
  };
}
