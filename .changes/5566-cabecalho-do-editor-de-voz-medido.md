---
impacto: nada_mudou
secao: corrigido
titulo: O cabeçalho do editor do agente de voz tem prova medida de que cabe a 320 px
---

O topo do editor do agente de voz já não passa da tela em celular estreito desde o conserto de `flex-wrap` + `min-w-0` + `break-words`, mas nada no repositório impedia a volta do defeito: o teste que existia só conferia o idioma dos rótulos. Agora `tests/unit/cabecalho-do-editor-de-voz.test.tsx` prende o contrato de classes que faz o nome comprido quebrar em vez de empurrar «Descartar»/«Salvar» para fora e, com `SONDA_CABECALHO_DE_VOZ=1`, mede o DOM real num Chromium com o Tailwind e a fonte do produto: a 320 px a tela não rola (`scrollWidth` 320 contra `clientWidth` 320), «Salvar» termina em 171 px e os botões descem de fileira; a 1280 px o topo continua numa fileira só. Sem o `min-w-0` a mesma medição acusa 332 px numa tela de 320 px. Nenhuma mudança de comportamento para quem já roda a instalação.

Contribuição de @webtecnica (#5566).
