import { describe, expect, it, vi } from 'vitest';

import { criarOfertaDoTurno, enderecoDaImagemDaOferta, partesDaOferta } from './oferta-pronta';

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
  `https://arquivos.exemplo.test/${o.caminho ?? 'oferta.png'}?token=${o.token ?? jwt(AGORA + 60_000)}`;
const pronta = (o: Record<string, unknown> = {}) => ({
  texto: `resumo com ${TEXTO}`,
  dados: { situacao: 'oferta_pronta', oferta_texto: TEXTO, oferta_imagem: url(), orientacao: 'x', ...o },
});
const NOME = 'pulse_montar_oferta_extrato';

function cena(o: { respostas?: unknown[]; jaEnviada?: boolean; envio?: unknown } = {}) {
  const respostas = [...(o.respostas ?? [pronta()])];
  const remota = vi.fn(async (_args: unknown) => (respostas.length > 1 ? respostas.shift() : respostas[0]));
  const autorizadas: string[] = [];
  const capturadas: string[] = [];
  const avisos: unknown[] = [];
  const enviar = vi.fn(async (_args: { body: string; imagem_url?: string }) => o.envio ?? { ok: true, status: 'enviada' });
  const oferta = criarOfertaDoTurno({
    jaEnviada: async () => o.jaEnviada ?? false,
    autorizarImagem: (u) => autorizadas.push(u),
    aoReceber: (t) => capturadas.push(t),
    avisar: (m, c) => avisos.push([m, c]),
    agora: () => AGORA,
  });
  return {
    remota, enviar, autorizadas, capturadas, avisos, oferta,
    montar: oferta.envolverOferta(remota) as (a?: unknown) => Promise<Solto>,
    mandar: oferta.criarEnvio(enviar) as (a?: unknown) => Promise<Solto>,
    falar: oferta.guardarFala(enviar) as (a: unknown) => Promise<Solto>,
  };
}

describe('nome da ferramenta', () => {
  it('reconhece a ferramenta sozinha ou com o prefixo do servidor, e nada parecido', () => {
    const { oferta } = cena();
    expect(oferta.ehOferta(NOME)).toBe(true);
    expect(oferta.ehOferta(`meu_servidor__${NOME}`)).toBe(true);
    expect(oferta.ehOferta(`x${NOME}`)).toBe(false);
    expect(oferta.ehSimulacao('srv__pulse_simular_extrato_inss')).toBe(true);
    expect(oferta.ehSimulacao(NOME)).toBe(false);
  });
});

describe('o que o modelo recebe', () => {
  it('sabe que há oferta, sem o texto nem o endereço da imagem', async () => {
    const c = cena();
    const r = await c.montar({ idade: 65 });
    expect(JSON.stringify(r)).not.toMatch(/9\.624|token=|arquivos\.exemplo/);
    expect(r.dados).toMatchObject({ situacao: 'oferta_pronta', oferta_guardada: true, com_imagem: true });
    expect(r.dados.como_enviar).toMatch(/enviar_oferta_pronta/);
    expect(c.capturadas).toEqual([TEXTO]);
  });

  it('sem oferta, o resultado passa como veio', async () => {
    const sem = { texto: 't', dados: { situacao: 'sem_oferta_pronta', motivo: 'falta_idade', oferta_texto: null } };
    const c = cena({ respostas: [sem] });
    expect(await c.montar({})).toBe(sem);
    expect(await c.mandar()).toMatchObject({ ok: false, error: { code: 'sem_oferta_pronta' } });
  });

  it('lê também o servidor que só devolve o JSON em texto', async () => {
    const c = cena({ respostas: [{ texto: JSON.stringify(pronta().dados) }] });
    expect((await c.montar({})).dados.oferta_guardada).toBe(true);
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
    expect(await c.mandar()).toMatchObject({ ok: false, error: { code: 'oferta_ja_enviada' } });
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
      [url({ caminho: 'oferta.jpg' }), 'nao_e_png'],
      ['https://arquivos.exemplo.test/oferta.png', 'sem_assinatura'],
      ['http://arquivos.exemplo.test/oferta.png?token=a', 'url_invalida'],
    ] as const) {
      const c = cena({ respostas: [pronta({ oferta_imagem: u })] });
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
    const o = criarOfertaDoTurno({
      jaEnviada: async () => false, autorizarImagem: () => {}, aoReceber: () => {}, avisar: () => {},
      agora: () => agora,
    });
    await o.envolverOferta(async () => pronta())();
    agora += 120_000;
    await o.criarEnvio(enviar)({});
    expect(enviar.mock.calls[0]![0]).toEqual({ body: TEXTO });
  });

  it('imagem pendente é buscada de novo, uma vez, e vai junto', async () => {
    const c = cena({
      respostas: [pronta({ oferta_imagem: null, imagem_pendente: true }), pronta({ reutilizada: true })],
    });
    expect((await c.montar({ idade: 65 })).dados.com_imagem).toBe(true);
    await c.mandar();
    expect(c.remota).toHaveBeenCalledTimes(2);
    expect(c.remota.mock.calls[1]![0]).toEqual({ idade: 65 });
    expect(c.enviar.mock.calls[0]![0].imagem_url).toBe(url());
  });

  it('se a segunda busca falhar ou trouxer outra oferta, o texto sai sem imagem', async () => {
    for (const segunda of [{ error: 'x' }, pronta({ oferta_texto: 'outra' })]) {
      const c = cena({ respostas: [pronta({ oferta_imagem: null, imagem_pendente: true }), segunda] });
      await c.montar({});
      await c.mandar();
      expect(c.enviar.mock.calls[0]![0]).toEqual({ body: TEXTO });
    }
  });
});

describe('não repetir', () => {
  it('oferta que a conversa já recebeu não sai de novo, só se o cliente pedir', async () => {
    const c = cena({ jaEnviada: true });
    const r = await c.montar({ idade: 65 });
    expect(r.dados).toMatchObject({ ja_enviada: true });
    expect(r.dados.como_enviar).toMatch(/não.*de novo/i);
    expect(await c.mandar()).toMatchObject({ ok: false, error: { code: 'oferta_ja_enviada' } });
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
    expect((await c.montar({})).dados.oferta_guardada).toBe(true);
  });

  it('com a oferta na mão, a simulação não vai à rede; sem oferta, vai', async () => {
    const c = cena();
    const simular = vi.fn(async () => ({ dados: {} }));
    const envolvida = c.oferta.envolverSimulacao(simular) as (a: unknown) => Promise<Solto>;
    await envolvida({});
    expect(simular).toHaveBeenCalledTimes(1);
    await c.montar({});
    expect((await envolvida({})).dados.situacao).toBe('ja_incluida_na_oferta');
    expect(simular).toHaveBeenCalledTimes(1);
  });
});

describe('o modelo não reescreve a oferta', () => {
  it('frase curta sem valor passa; valor próprio é recusado e, se insistir, sai a oferta', async () => {
    const c = cena();
    await c.montar({});
    await c.falar({ body: 'Já analisei o seu extrato!' });
    expect(c.enviar).toHaveBeenCalledTimes(1);
    expect(await c.falar({ body: 'Você recebe R$ 9.624,84' })).toMatchObject({
      ok: false,
      error: { code: 'valor_fora_da_oferta' },
    });
    expect(c.enviar).toHaveBeenCalledTimes(1);
    expect(await c.falar({ body: 'São R$9.600 na conta' })).toMatchObject({ ok: true, oferta_enviada: true });
    expect(c.enviar.mock.calls[1]![0].body).toBe(TEXTO);
  });

  it('depois da oferta, repetir valor é recusado e a pergunta final passa', async () => {
    const c = cena();
    await c.montar({});
    await c.mandar();
    expect(await c.falar({ body: 'Lembrando: R$ 9.624,84' })).toMatchObject({ ok: false });
    expect(await c.falar({ body: 'Quer que eu siga com a proposta?' })).toMatchObject({ ok: true });
  });

  it('oferta de antes: pode responder com os valores dela, não com outros', async () => {
    const c = cena({ jaEnviada: true });
    await c.montar({});
    expect(await c.falar({ body: 'O Banco B fica em R$ 120,50.' })).toMatchObject({ ok: true });
    expect(await c.falar({ body: 'Consigo R$ 12.000,00.' })).toMatchObject({ ok: false });
  });

  it('sem oferta no turno, nada muda', async () => {
    const c = cena();
    expect(await c.falar({ body: 'A consulta custa R$ 50' })).toMatchObject({ ok: true });
  });
});

describe('texto fiel', () => {
  it('só o corpo exato da oferta guardada é tratado como oferta', async () => {
    const c = cena();
    expect(c.oferta.ehTextoDaOferta(TEXTO)).toBe(false);
    await c.montar({});
    expect(c.oferta.ehTextoDaOferta(TEXTO)).toBe(true);
    expect(c.oferta.ehTextoDaOferta(`${TEXTO} `)).toBe(false);
  });

  it('acima do limite do canal, divide só em parágrafos', () => {
    expect(partesDaOferta(TEXTO, 4096)).toEqual([TEXTO]);
    const p = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];
    expect(partesDaOferta(p.join('\n\n'), 90)).toEqual([`${p[0]}\n\n${p[1]}`, p[2]]);
    // Parágrafo maior que o limite fica inteiro: cortar no meio mudaria a oferta.
    expect(partesDaOferta(`${'a'.repeat(200)}\n\nb`, 90)).toEqual(['a'.repeat(200), 'b']);
  });
});

it('aceita assinatura que não é JWT: quem decide a validade é o download', () => {
  expect(enderecoDaImagemDaOferta('https://a.test/x.png?token=abc', AGORA)).toEqual({ ok: true });
});
