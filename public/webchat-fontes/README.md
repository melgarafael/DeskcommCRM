# Fontes da janela do chat no site

Os dois `.woff2` desta pasta são os que a janela do chat (`/chat/<chave>`) usa quando a conexão
escolhe a fonte `sora` ou `inter` (`metadata.webchat.fonte`). Ficam em `public/` porque a janela
é HTML montado em `lib/channels/webchat/janela-html.ts`, fora do `next/font`, e precisa de um
endereço fixo na MESMA origem: a janela nunca busca fonte em terceiro.

São cópias byte a byte de `app/fonts/` (a origem e o jeito de baixar de novo estão no README de
lá). Quem confere que as cópias não divergiram é `lib/channels/webchat/janela-html.test.ts`.

| Arquivo | Família | Pesos | Cobertura |
|---|---|---|---|
| `sora-100-800-latin.woff2` | Sora | variável 100–800 | latin |
| `inter-100-900-latin.woff2` | Inter | variável 100–900 | latin |

Licença: SIL Open Font License 1.1, em `OFL.txt` nesta pasta.

Para acrescentar uma fonte: copie o `.woff2` para cá, inclua o aviso de direito autoral dela no
`OFL.txt`, acrescente a entrada em `FONTES_PROPRIAS` (`janela-html.ts`) e o valor no `fonte` do
schema (`config.ts`). O caminho só é servido a quem não tem sessão por causa da entrada de
`/webchat-fontes/` em `lib/auth/public-paths.ts`.
