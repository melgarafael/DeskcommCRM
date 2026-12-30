/**
 * A OFERTA QUE O SISTEMA DA EMPRESA JÁ ENTREGOU PRONTA SAI COMO VEIO.
 *
 * Uma ferramenta externa pode devolver a mensagem inteira (`oferta_texto`) e a imagem dela
 * (`oferta_imagem`). Se o texto passa pelo modelo como dado comum, ele resume, muda número ou
 * corta em bolhas, e a imagem não sai. Aqui o turno GUARDA a oferta: o modelo só fica sabendo
 * que ela existe e pede o envio por `enviar_oferta_pronta`, sem argumento de texto.
 *
 * O envio continua sendo o `send_message` do turno, com a cadeia de travas inteira (parada,
 * LGPD, ritmo, restrição comercial, promessa). Este módulo não toca em canal nem em banco.
 *
 * Só vale para as ferramentas nomeadas abaixo, que o administrador liga por agente na lista de
 * ferramentas do servidor MCP externo (nada vem ligado de fábrica).
 */
import { z } from 'zod';

import { formatoDeImagemPorUrl } from './imagem-por-url';

export const ENVIAR_OFERTA_PRONTA = 'enviar_oferta_pronta';
const FERRAMENTA_DE_OFERTA = 'pulse_montar_oferta_extrato';
const FERRAMENTA_DE_SIMULACAO = 'pulse_simular_extrato_inss';

/** O WhatsApp aceita bem mais num texto só, mas 4096 vale em todos os canais oficiais. */
export const LIMITE_DO_TEXTO_DA_OFERTA = 4096;

/** O servidor de cada agente entra com prefixo: `<servidor>__<ferramenta>`. */
const ehFerramenta = (nome: string, alvo: string) => nome === alvo || nome.endsWith(`__${alvo}`);

/** A definição que o modelo vê. Entra no turno só quando a ferramenta de oferta está ligada. */
export const DEFINICAO_DO_ENVIO_DA_OFERTA = {
  description:
    'Envia ao cliente a oferta que o sistema da empresa montou neste turno: a mensagem completa e, em seguida, a ' +
    'imagem. Use depois da consulta da oferta, quando for a hora de apresentar. O texto sai exatamente como foi montado.',
  inputSchema: z.object({
    cliente_pediu_de_novo: z
      .boolean()
      .optional()
      .describe('true só se o cliente pediu para receber outra vez uma oferta que já recebeu.'),
  }),
};

type Executa = (...args: never[]) => unknown;
type Campos = Record<string, unknown>;
type EnvioDaOferta = { body: string; imagem_url?: string };

interface Oferta {
  texto: string;
  /** Resolve no endereço validado, ou `null` quando a oferta sai só com o texto. */
  imagem: Promise<string | null>;
  jaEnviada: boolean;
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

/** O mesmo resultado sem o link assinado: é o que pode seguir para a conferência de promessa. */
export function semEnderecoDaImagem(resultado: unknown): unknown {
  const r = objeto(resultado);
  const dados = objeto(r?.dados);
  if (!r || !dados || !('oferta_imagem' in dados)) return resultado;
  const { oferta_imagem: _imagem, ...resto } = dados;
  return { ...r, dados: resto };
}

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
export function enderecoDaImagemDaOferta(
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
export function partesDaOferta(texto: string, limite = LIMITE_DO_TEXTO_DA_OFERTA): string[] {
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

const recusa = (code: string, message: string) => ({ ok: false as const, error: { code, message } });

export interface OpcoesDaOferta {
  /** A conversa já recebeu este texto? Falha de leitura é problema de quem lê: aqui conta como não. */
  jaEnviada: (texto: string) => Promise<boolean>;
  /** Registra o endereço validado como visto numa ferramenta deste turno. */
  autorizarImagem: (url: string) => void;
  /** O texto da oferta é dado consultado no sistema da empresa: dá lastro aos valores. */
  aoReceber: (texto: string) => void;
  avisar: (mensagem: string, campos: Record<string, unknown>) => void;
  agora: () => number;
}

/** O estado da oferta de UM turno. */
export function criarOfertaDoTurno(o: OpcoesDaOferta) {
  let oferta: Oferta | null = null;
  let recusasDeValor = 0;
  const enviadasNoTurno = new Set<string>();
  const consultas = new Map<string, Promise<unknown>>();

  function conferirImagem(dados: Campos): string | null {
    const url = typeof dados.oferta_imagem === 'string' ? dados.oferta_imagem.trim() : '';
    if (url === '') return null;
    const conferida = enderecoDaImagemDaOferta(url, o.agora());
    if (!conferida.ok) {
      o.avisar('oferta pronta: imagem recusada, sai só o texto', { motivo: conferida.motivo });
      return null;
    }
    o.autorizarImagem(url);
    return url;
  }

  /** A imagem que não ficou pronta a tempo: uma segunda consulta, em paralelo com o modelo. */
  async function buscarImagemPendente(texto: string, consultar: () => Promise<unknown>) {
    try {
      const dados = dadosDe(await consultar());
      const url = dados?.oferta_texto === texto ? conferirImagem(dados) : null;
      if (url === null) o.avisar('oferta pronta: imagem não ficou pronta, sai só o texto', { motivo: 'imagem_pendente' });
      return url;
    } catch {
      o.avisar('oferta pronta: imagem não ficou pronta, sai só o texto', { motivo: 'consulta_falhou' });
      return null;
    }
  }

  async function receber(resultado: unknown, consultar: () => Promise<unknown>): Promise<unknown> {
    const dados = dadosDe(resultado);
    const texto = typeof dados?.oferta_texto === 'string' ? dados.oferta_texto : '';
    if (dados === null || texto.trim() === '') return resultado;
    const pendente =
      dados.imagem_pendente === true || dados.oferta_imagem_motivo === 'imagem_sem_tempo';
    const pronta = conferirImagem(dados);
    const imagem =
      pronta === null && pendente
        ? buscarImagemPendente(texto, consultar)
        : Promise.resolve(pronta);
    const jaEnviada = enviadasNoTurno.has(texto) || (await o.jaEnviada(texto).catch(() => false));
    oferta = { texto, imagem, jaEnviada };
    o.aoReceber(texto);
    // Sem o texto nem o endereço: o que o modelo não vê, ele não reescreve nem grava no rastro.
    const { oferta_texto: _t, oferta_imagem: _i, oferta_imagem_motivo: _m, imagem_pendente: _p, ...resto } = dados;
    return {
      dados: {
        ...resto,
        oferta_guardada: true,
        com_imagem: pronta !== null || pendente,
        ja_enviada: jaEnviada,
        como_enviar: jaEnviada
          ? 'O cliente JÁ recebeu esta mesma oferta nesta conversa e nada mudou. Não envie de novo nem repita os valores: ' +
            'siga a conversa. Só se ele pedir para receber outra vez, chame enviar_oferta_pronta com cliente_pediu_de_novo.'
          : 'A mensagem completa e a imagem estão guardadas. Para apresentar, chame enviar_oferta_pronta: ela sai igual ao ' +
            'que o sistema montou. Não escreva valores nem resuma a oferta em send_message; antes dela cabe uma frase ' +
            'curta sem valores, e depois só uma pergunta de fechamento.',
      },
    };
  }

  /** Chama `enviar` com a oferta guardada, exatamente como veio. */
  async function mandar(enviar: Executa, extras: unknown[]): Promise<unknown> {
    const atual = oferta;
    if (atual === null)
      return recusa('sem_oferta_pronta', 'Não há oferta pronta neste turno. Consulte a oferta antes de enviar.');
    let imagem = await atual.imagem;
    if (imagem !== null) {
      const conferida = enderecoDaImagemDaOferta(imagem, o.agora());
      if (!conferida.ok) {
        o.avisar('oferta pronta: imagem recusada, sai só o texto', { motivo: conferida.motivo });
        imagem = null;
      }
    }
    const args: EnvioDaOferta = { body: atual.texto, ...(imagem !== null ? { imagem_url: imagem } : {}) };
    const resultado = await (enviar as (...a: unknown[]) => unknown)(args, ...extras);
    if (objeto(resultado)?.ok === true) {
      enviadasNoTurno.add(atual.texto);
      atual.jaEnviada = true;
    }
    return resultado;
  }

  return {
    ehOferta: (nome: string) => ehFerramenta(nome, FERRAMENTA_DE_OFERTA),
    ehSimulacao: (nome: string) => ehFerramenta(nome, FERRAMENTA_DE_SIMULACAO),

    /** O corpo é, letra por letra, a oferta guardada: nenhuma etapa de formato mexe nele. */
    ehTextoDaOferta: (corpo: string) => oferta !== null && corpo === oferta.texto,

    /** A consulta da oferta: guarda o que veio e poupa a repetição igual no mesmo turno. */
    envolverOferta:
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

    /** A oferta já traz a simulação: com ela na mão, simular de novo só faz o cliente esperar. */
    envolverSimulacao:
      <F extends Executa>(executar: F) =>
      async (...args: Parameters<F>): Promise<unknown> =>
        oferta === null
          ? executar(...args)
          : {
              dados: {
                situacao: 'ja_incluida_na_oferta',
                orientacao: 'A oferta deste turno já saiu desta mesma simulação. Não simule de novo: siga com a oferta.',
              },
            },

    /** O `execute` de `enviar_oferta_pronta`. */
    criarEnvio:
      (enviar: Executa) =>
      async (args?: unknown, ...extras: unknown[]): Promise<unknown> => {
        if (oferta?.jaEnviada === true && objeto(args)?.cliente_pediu_de_novo !== true)
          return recusa(
            'oferta_ja_enviada',
            'O cliente já recebeu esta oferta. Não envie de novo: siga a conversa ou encerre o turno.',
          );
        return mandar(enviar, extras);
      },

    /**
     * O `send_message` comum, num turno com oferta: valor em reais só sai pela oferta. Na segunda
     * tentativa quem sai é a própria oferta, para o cliente não ficar sem resposta.
     */
    guardarFala:
      (enviar: Executa) =>
      async (args: unknown, ...extras: unknown[]): Promise<unknown> => {
        const seguir = () => (enviar as (...a: unknown[]) => unknown)(args, ...extras);
        if (oferta === null) return seguir();
        const corpo = objeto(args)?.body;
        const valores = typeof corpo === 'string' ? valoresEmReais(corpo) : [];
        if (valores.length === 0) return seguir();
        if (oferta.jaEnviada && !enviadasNoTurno.has(oferta.texto)) {
          const daOferta = new Set(valoresEmReais(oferta.texto));
          if (valores.every((v) => daOferta.has(v))) return seguir();
        }
        recusasDeValor += 1;
        if (!oferta.jaEnviada && recusasDeValor >= 2) {
          const resultado = await mandar(enviar, extras);
          return objeto(resultado)?.ok === true
            ? {
                ...(resultado as Campos),
                oferta_enviada: true,
                orientacao: 'O seu texto não saiu: no lugar dele o cliente recebeu a oferta completa. Não repita valores.',
              }
            : resultado;
        }
        return recusa(
          'valor_fora_da_oferta',
          oferta.jaEnviada
            ? 'O cliente já tem os valores na oferta. Nada foi enviado: mande só a pergunta de fechamento, sem valores.'
            : 'Valores da oferta não saem em texto seu. Nada foi enviado: chame enviar_oferta_pronta.',
        );
      },
  };
}
