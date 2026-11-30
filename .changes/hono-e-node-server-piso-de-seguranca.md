---
impacto: nada_mudou
secao: corrigido
titulo: O piso do override das dependências transitivas de HTTP sobe para hono 4.13.16 e @hono/node-server 2.1.6
---

O `hono` não é dependência direta do CRM: ele entra por transitiva, preso pelo `overrides` do
`package.json`. O piso estava em `^4.13.5`, que resolvia **4.13.14** no lock — e o OSV acusa nessa
versão cinco avisos (um deles baixo, os outros quatro moderados), todos corrigidos em **4.13.16**.
O `@hono/node-server` ao lado resolvia **2.1.5**, com dois moderados corrigidos em **2.1.6**.

Os avisos que importam para quem roda o CRM: `mount()` encaminhando caminho que atravessa middleware,
`RegExpRouter` pulando middleware de wildcard em certos conjuntos de rota, `csrf()` não checando
requisição de *hyperlink auditing*, `validator('form')` pulando validação em `multipart/form-data`, e o
`@hono/node-server` tratando `\` no caminho como separador.

Nada muda para quem opera: o lock sobe para **hono 4.13.23** e **@hono/node-server 2.1.11** (o range é
`^`, então o resolvido é o mais novo da série 4.13.x), sem mudança de código, sem migração, sem reinício
extra. Depois da troca o OSV não acusa mais nenhum dos dois — o único aviso que sobra no lock é
`@vitest/mocker`, que é de desenvolvimento (roda no teste, não no produto) e fica para quando o vitest
subir de série.
