---
impacto: nada_mudou
secao: corrigido
titulo: O override das dependências transitivas ganha piso para cross-spawn 7.1.0 e terser 5.51.3
---

Nem o `cross-spawn` nem o `terser` são dependência direta do CRM: os dois entram por transitiva, e o
`overrides` do `package.json` passa a pôr um piso neles, como já faz com o `hono`.

O `cross-spawn` chega pelo SDK do MCP (`@modelcontextprotocol/sdk`) e pelo `eslint`, e resolvia
**7.0.6** no lock — versão com um aviso crítico (GHSA-ghv9-86vm-4v8m), corrigido em **7.1.0**. O defeito
só existe no Windows, onde a instalação não roda; mesmo assim a versão estava no disco e aparecia nos
relatórios de segurança de quem audita a instalação. O `terser` chega pelo `webpack` (via
`minimizer-webpack-plugin`) e como dependência opcional do `vite`, e resolvia **5.51.2**, com um aviso
médio (GHSA-6jpm-p5cq-9q44) corrigido em **5.51.3**.

O CRM não chama esse código no servidor: nenhum arquivo do repositório importa `cross-spawn` ou
`terser`, e nenhuma configuração do vite ou do vitest liga a minificação pelo terser.

Nada muda para quem opera: o lock sobe para **cross-spawn 7.1.2** e **terser 5.51.4** (o range é `^`,
então o resolvido é o mais novo da mesma série, sem pular para a 8.x do cross-spawn), sem mudança de
código, sem migração, sem reinício extra. O aviso de `@vitest/mocker` segue fora deste conserto: é de
desenvolvimento e sobe junto com a série do vitest.
