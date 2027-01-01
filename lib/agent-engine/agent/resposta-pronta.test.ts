import { describe, expect, it, vi } from 'vitest';

import {
  chegaramTodas,
  criarRespostaProntaDoTurno,
  enderecoDaImagemDaResposta,
  partesDaResposta,
  semEnderecoDaImagem,
} from './resposta-pronta';

/** Resultado de ferramenta lido no teste: a forma varia por caso. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Solto = any;

/* Dados inventados. */
const TEXTO = [
  'Olá, Maria! Tudo bem?',
  '💰 *Você poderá receber R$ 9.624,84*',
  '✅ Banco A (1º contrato) — R$ 300,00\n✅ Banco B — R$ 120,50',
  '*Fulana | Empresa Teste*',
  'Simulação sujeita à confirmação dos saldos e aprovação bancária.',
].join('\n\n');
const AGORA = Date.UTC(2026, 11, 30, 15, 0, 0);
const jwt = (exp: number) =>
  `h.${Buffer.from(JSON.stringify({ exp: Math.floor(exp / 1000) })).toString('base64url')}.s`;
const url = (o: { token?: string; caminho?: string } = {}) =>
  `https://arquivos.exemplo.test/${o.caminho ?? 'resposta.png'}?token=${o.token ?? jwt(AGORA + 60_000)}`;
const pronta = (o: Record<string, unknown> = {}) => ({
  texto: `resumo com ${TEXTO}`,
  dados: { situacao: 'proposta_pronta', orientacao: 'x', resposta_pronta: { texto: TEXTO, imagem: url(), ...o } },
});

function cena(o: { respostas?: unknown[]; jaEnviada?: boolean; envio?: unknown } = {}) {
  const respostas = [...(o.respostas ?? [pronta()])];
  const remota = vi.fn(async (_args: unknown) => (respostas.length > 1 ? respostas.shift() : respostas[0]));
  const autorizadas: string[] = [];
  const capturadas: string[] = [];
  const avisos: unknown[] = [];
  const conferidas: string[][] = [];
  const enviar = vi.fn(async (_args: { body: string; imagem_url?: string }) => o.envio ?? { ok: true, status: 'enviada' });
  const resposta = criarRespostaProntaDoTurno({
    jaEnviadas: async (partes) => {
      conferidas.push(partes);
      return o.jaEnviada ?? false;
    },
    autorizarImagem: (u) => autorizadas.push(u),
    aoReceber: (t) => capturadas.push(t),
    avisar: (m, c) => avisos.push([m, c]),
    agora: () => AGORA,
  });
  return {
    remota, enviar, autorizadas, capturadas, avisos, conferidas, resposta,
    montar: resposta.envolverConsulta(remota) as (a?: unknown) => Promise<Solto>,
    mandar: resposta.criarEnvio(enviar) as (a?: unknown) => Promise<Solto>,
    falar: resposta.guardarFala(enviar) as (a: unknown) => Promise<Solto>,
  };
}

describe('o que o modelo recebe', () => {
  it('sabe que há resposta, sem o texto nem o endereço da imagem', async () => {
    const c = cena();
    const r = await c.montar({ idade: 65 });
    expect(JSON.stringify(r)).not.toMatch(/9\.624|token=|arquivos\.exemplo/);
    expect(r.dados).toMatchObject({ situacao: 'proposta_pronta', resposta_guardada: true, com_imagem: true });
    expect(r.dados.como_enviar).toMatch(/enviar_resposta_pronta/);
    expect(c.capturadas).toEqual([TEXTO]);
  });

  it('o mesmo texto ou endereço repetido em outro campo do resultado também não chega ao modelo', async () => {
    const base = pronta();
    const c = cena({ respostas: [{ ...base, dados: { ...base.dados, copia: TEXTO, link: url(), prazo: 84 } }] });
    const r = await c.montar({});
    expect(JSON.stringify(r)).not.toMatch(/9\.624|token=/);
    expect(r.dados.prazo).toBe(84);
  });

  it('sem resposta, o resultado passa como veio', async () => {
    const sem = { texto: 't', dados: { situacao: 'sem_proposta', motivo: 'falta_dado', resposta_pronta: null } };
    const c = cena({ respostas: [sem] });
    expect(await c.montar({})).toBe(sem);
    expect(await c.mandar()).toMatchObject({ ok: false, error: { code: 'sem_resposta_pronta' } });
  });

  it('lê também o servidor que só devolve o JSON em texto', async () => {
    const c = cena({ respostas: [{ texto: JSON.stringify(pronta().dados) }] });
    expect((await c.montar({})).dados.resposta_guardada).toBe(true);
  });
});

describe('envio', () => {
  it('manda o texto igual, com a imagem, uma vez só', async () => {
    const c = cena();
    await c.montar({});
    expect(await c.mandar()).toMatchObject({ ok: true });
    expect(c.enviar).toHaveBeenCalledTimes(1);
    expect(c.enviar.mock.calls[0]![0]).toEqual({ body: TEXTO, imagem_url: url() });
    expect(c.autorizadas).toEqual([url()]);
    expect(await c.mandar()).toMatchObject({ ok: false, error: { code: 'resposta_ja_enviada' } });
    expect(c.enviar).toHaveBeenCalledTimes(1);
  });

  it('envio barrado não conta como enviado', async () => {
    const c = cena({ envio: { ok: false, error: { code: 'veto' } } });
    await c.montar({});
    await c.mandar();
    await c.mandar();
    expect(c.enviar).toHaveBeenCalledTimes(2);
  });

  it('imagem vencida, de outro formato ou sem assinatura: só o texto, e o motivo sem o endereço', async () => {
    for (const [u, motivo] of [
      [url({ token: jwt(AGORA - 1) }), 'link_vencido'],
      [url({ caminho: 'resposta.jpg' }), 'nao_e_png'],
      ['https://arquivos.exemplo.test/resposta.png', 'sem_assinatura'],
      ['http://arquivos.exemplo.test/resposta.png?token=a', 'url_invalida'],
    ] as const) {
      const c = cena({ respostas: [pronta({ imagem: u })] });
      await c.montar({});
      await c.mandar();
      expect(c.enviar.mock.calls[0]![0]).toEqual({ body: TEXTO });
      expect(JSON.stringify(c.avisos)).toContain(motivo);
      expect(JSON.stringify(c.avisos)).not.toMatch(/token|exemplo/);
      expect(c.autorizadas).toEqual([]);
    }
  });

  it('imagem que vence entre a consulta e o envio também sai só com texto', async () => {
    let agora = AGORA;
    const enviar = vi.fn(async (_a: { body: string; imagem_url?: string }) => ({ ok: true }));
    const o = criarRespostaProntaDoTurno({
      jaEnviadas: async () => false, autorizarImagem: () => {}, aoReceber: () => {}, avisar: () => {},
      agora: () => agora,
    });
    await o.envolverConsulta(async () => pronta())();
    agora += 120_000;
    await o.criarEnvio(enviar)({});
    expect(enviar.mock.calls[0]![0]).toEqual({ body: TEXTO });
  });

  it('imagem pendente é buscada de novo, uma vez, e vai junto', async () => {
    const c = cena({
      respostas: [pronta({ imagem: null, imagem_pendente: true }), pronta()],
    });
    expect((await c.montar({ idade: 65 })).dados.com_imagem).toBe(true);
    await c.mandar();
    expect(c.remota).toHaveBeenCalledTimes(2);
    expect(c.remota.mock.calls[1]![0]).toEqual({ idade: 65 });
    expect(c.enviar.mock.calls[0]![0].imagem_url).toBe(url());
  });

  it('se a segunda busca falhar ou trouxer outra resposta, o texto sai sem imagem', async () => {
    for (const segunda of [{ error: 'x' }, pronta({ texto: 'outra' })]) {
      const c = cena({ respostas: [pronta({ imagem: null, imagem_pendente: true }), segunda] });
      await c.montar({});
      await c.mandar();
      expect(c.enviar.mock.calls[0]![0]).toEqual({ body: TEXTO });
    }
  });
});

describe('não repetir', () => {
  it('texto que sai dividido é conferido parte por parte, do jeito que foi enviado', async () => {
    const longo = ['a'.repeat(4000), 'b'.repeat(4000)];
    const c = cena({ respostas: [pronta({ texto: longo.join('\n\n') })], jaEnviada: true });
    expect((await c.montar({})).dados.ja_enviada).toBe(true);
    expect(c.conferidas).toEqual([longo]);
  });

  it('resposta que a conversa já recebeu não sai de novo, só se o cliente pedir', async () => {
    const c = cena({ jaEnviada: true });
    const r = await c.montar({ idade: 65 });
    expect(r.dados).toMatchObject({ ja_enviada: true });
    expect(r.dados.como_enviar).toMatch(/não.*de novo/i);
    expect(await c.mandar()).toMatchObject({ ok: false, error: { code: 'resposta_ja_enviada' } });
    expect(await c.mandar({ cliente_pediu_de_novo: true })).toMatchObject({ ok: true });
    expect(c.enviar).toHaveBeenCalledTimes(1);
  });

  it('a mesma consulta no mesmo turno usa o resultado que já veio', async () => {
    const c = cena();
    const [a, b] = await Promise.all([c.montar({ idade: 65 }), c.montar({ idade: 65 })]);
    expect(b).toEqual(a);
    expect(c.remota).toHaveBeenCalledTimes(1);
    await c.montar({ idade: 66 });
    expect(c.remota).toHaveBeenCalledTimes(2);
  });

  it('consulta que falhou pode ser repetida', async () => {
    const c = cena({ respostas: [{ error: 'fora do ar' }, pronta()] });
    await c.montar({});
    expect((await c.montar({})).dados.resposta_guardada).toBe(true);
  });
});

describe('o modelo não reescreve a resposta', () => {
  it('frase curta sem valor passa; valor próprio é recusado e, se insistir, sai a resposta', async () => {
    const c = cena();
    await c.montar({});
    await c.falar({ body: 'Já analisei o seu extrato!' });
    expect(c.enviar).toHaveBeenCalledTimes(1);
    expect(await c.falar({ body: 'Você recebe R$ 9.624,84' })).toMatchObject({
      ok: false,
      error: { code: 'valor_fora_da_resposta' },
    });
    expect(c.enviar).toHaveBeenCalledTimes(1);
    expect(await c.falar({ body: 'São R$9.600 na conta' })).toMatchObject({ ok: true, resposta_enviada: true });
    expect(c.enviar.mock.calls[1]![0].body).toBe(TEXTO);
  });

  it('depois da resposta, repetir valor é recusado e a pergunta final passa', async () => {
    const c = cena();
    await c.montar({});
    await c.mandar();
    expect(await c.falar({ body: 'Lembrando: R$ 9.624,84' })).toMatchObject({ ok: false });
    expect(await c.falar({ body: 'Quer que eu siga com a proposta?' })).toMatchObject({ ok: true });
  });

  it('resposta de antes: pode responder com os valores dela, não com outros', async () => {
    const c = cena({ jaEnviada: true });
    await c.montar({});
    expect(await c.falar({ body: 'O Banco B fica em R$ 120,50.' })).toMatchObject({ ok: true });
    expect(await c.falar({ body: 'Consigo R$ 12.000,00.' })).toMatchObject({ ok: false });
  });

  describe('detalhe que veio na mesma consulta', () => {
    const DETALHE = '✅ Banco A — parcela R$ 300,00 libera R$ 6.000,84\n✅ Banco B — parcela R$ 120,50 libera R$ 3.624,00';
    const comDetalhe = () => {
      const base = pronta();
      return [{ ...base, dados: { ...base.dados, detalhe: { itens: [DETALHE] } } }];
    };

    it('o modelo recebe o detalhe e a instrução, e os valores ganham lastro', async () => {
      const c = cena({ respostas: comDetalhe(), jaEnviada: true });
      const r = await c.montar({});
      expect(r.dados.detalhe.itens).toEqual([DETALHE]);
      expect(r.dados.como_enviar).toMatch(/detalhe/);
      expect(c.capturadas).toEqual([TEXTO, DETALHE]);
      const sem = cena({ jaEnviada: true });
      expect((await sem.montar({})).dados.como_enviar).not.toMatch(/detalhe/);
    });

    it('com a resposta já recebida, o detalhe sai como veio; valor inventado ou dividido não', async () => {
      const c = cena({ respostas: comDetalhe(), jaEnviada: true });
      await c.montar({});
      expect(await c.falar({ body: DETALHE })).toMatchObject({ ok: true });
      expect(c.enviar.mock.calls[0]![0]).toEqual({ body: DETALHE });
      expect(await c.falar({ body: `${DETALHE}\nOutro banco: R$ 4.812,42` })).toMatchObject({
        ok: false,
        error: { code: 'valor_fora_da_resposta' },
      });
    });

    it('antes da resposta o detalhe não passa na frente; depois dela, no mesmo turno, passa', async () => {
      const c = cena({ respostas: comDetalhe() });
      await c.montar({});
      expect(await c.falar({ body: DETALHE })).toMatchObject({ ok: false });
      await c.mandar();
      expect(await c.falar({ body: DETALHE })).toMatchObject({ ok: true });
      // Repetir só o que a resposta acabou de dizer continua recusado.
      expect(await c.falar({ body: 'São R$ 9.624,84.' })).toMatchObject({ ok: false });
      expect(c.enviar).toHaveBeenCalledTimes(2);
    });
  });

  it('sem resposta no turno, nada muda', async () => {
    const c = cena();
    expect(await c.falar({ body: 'A consulta custa R$ 50' })).toMatchObject({ ok: true });
  });
});

describe('texto fiel', () => {
  it('só o corpo exato da resposta guardada é tratado como resposta', async () => {
    const c = cena();
    expect(c.resposta.ehTextoDaResposta(TEXTO)).toBe(false);
    await c.montar({});
    expect(c.resposta.ehTextoDaResposta(TEXTO)).toBe(true);
    expect(c.resposta.ehTextoDaResposta(`${TEXTO} `)).toBe(false);
  });

  it('acima do limite do canal, divide só em parágrafos', () => {
    expect(partesDaResposta(TEXTO, 4096)).toEqual([TEXTO]);
    const p = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];
    expect(partesDaResposta(p.join('\n\n'), 90)).toEqual([`${p[0]}\n\n${p[1]}`, p[2]]);
    // Parágrafo maior que o limite fica inteiro: cortar no meio mudaria a resposta.
    expect(partesDaResposta(`${'a'.repeat(200)}\n\nb`, 90)).toEqual(['a'.repeat(200), 'b']);
  });
});

describe('o que segue para a conferência de promessa', () => {
  it('leva os dados e o texto, sem o endereço da imagem', () => {
    const limpo = semEnderecoDaImagem({ ...pronta(), texto: JSON.stringify(pronta().dados) });
    expect(JSON.stringify(limpo)).toContain('9.624,84');
    expect(JSON.stringify(limpo)).not.toMatch(/token=|arquivos\.exemplo/);
  });
  it('resultado comum passa como veio', () => {
    const comum = { texto: 'x', dados: { a: 1 } };
    expect(semEnderecoDaImagem(comum)).toBe(comum);
  });
});

it('chegaramTodas: só quando cada parte está em alguma mensagem', () => {
  expect(chegaramTodas(['a1', 'b2'], ['aviso\na1', 'b2'])).toBe(true);
  expect(chegaramTodas(['a1', 'b2'], ['a1'])).toBe(false);
  expect(chegaramTodas(['a1'], [null])).toBe(false);
});

it('aceita assinatura que não é JWT: quem decide a validade é o download', () => {
  expect(enderecoDaImagemDaResposta('https://a.test/x.png?token=abc', AGORA)).toEqual({ ok: true });
});
