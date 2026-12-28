/**
 * `parseStageSuggestion` lê a resposta do classificador de estágio. Vale o estágio que
 * aparece primeiro NO TEXTO, e não o primeiro da lista `LEAD_STAGES`: com a regra antiga,
 * "lost, not won" virava `won`, porque `won` vem antes de `lost` na lista. Respostas
 * escritas à mão; o esperado de cada uma foi decidido antes de rodar.
 */
import { describe, expect, it } from 'vitest';

import { LEAD_STAGES } from './lead-state';
import { parseStageSuggestion } from './stage-classifier';

describe('o estágio é o primeiro do texto, não o primeiro da lista', () => {
  // Cada linha daqui saía diferente com a regra antiga (o valor antigo no comentário).
  it.each([
    ['lost, not won', 'lost'], // antes: won
    ['Lost — not won.', 'lost'], // antes: won
    ['negotiating, not qualified', 'negotiating'], // antes: qualified
    ['Está em lost, não won.', 'lost'], // antes: won
    ['Diría lost, no won.', 'lost'], // antes: won
    ['not won, lost', 'lost'], // antes: won (negado logo antes é pulado)
    ['não won. lost', 'lost'], // antes: won
    ['not lost', null], // antes: lost (o único estágio está negado)
  ] as const)('%j → %s', (texto, esperado) => {
    expect(parseStageSuggestion(texto)).toBe(esperado);
  });
});

describe('o que já funcionava continua igual', () => {
  it.each(LEAD_STAGES.map((s) => [s]))('a palavra sozinha: %s', (estagio) => {
    expect(parseStageSuggestion(estagio)).toBe(estagio);
  });

  it.each([
    ['  Lost.\n', 'lost'],
    ['WON!', 'won'],
    ['qualifying.', 'qualifying'],
    ['won, not lost', 'won'],
    // "no" não é negação: em português, "está no won" afirma o estágio.
    ['O lead está no won', 'won'],
    // Limite aceito: o "no" do espanhol também não nega.
    ['no won, lost', 'won'],
    ['perdido, não ganho', null],
    ['Não sei dizer.', null],
    ['', null],
    ['newsletter wonderful', null],
  ] as const)('%j → %s', (texto, esperado) => {
    expect(parseStageSuggestion(texto)).toBe(esperado);
  });
});
