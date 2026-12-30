# Painel de filtros do Inbox: antes e depois

Provas do PR #7373. São de duas origens, e elas não provam a mesma coisa:

- `app-*`: o app rodando (`next dev`) contra um Supabase de teste, com login pela tela.
- `aberto-*` e `fechado-*`: a sonda `tests/sonda-inbox-topo-1280.test.tsx`, que monta só o topo da
  coluna com o CSS e a fonte do produto, em quatro larguras. **Não é** a aplicação inteira.

## Antes

![antes](antes.png)

## No app

| O que mostra | Imagem |
|---|---|
| Painel fechado, aba Fila | ![fechado](app-fila-fechado.png) |
| Painel aberto | ![aberto](app-fila-aberto.png) |
| Com filtro ligado | ![com filtro](app-fila-com-filtro.png) |
| Menu da ordem da fila | ![ordem](app-fila-ordem.png) |
| Número lembrado (já removido): o painel abre sozinho | ![número lembrado](app-numero-lembrado-abre.png) |
| Painel com a linha Fila (setores ligados) | ![painel com fila](app-painel-com-fila.png) |
| Opções do filtro de fila | ![opções](app-fila-opcoes.png) |
| Fila escolhida | ![escolhida](app-fila-escolhida.png) |
| Celular, aba Fila | ![celular](app-celular-fila.png) |

## Na sonda, por largura da coluna

| Largura | Fechado | Aberto |
|---|---|---|
| 240 px | ![fechado](fechado-240px.png) | ![aberto](aberto-240px.png) |
| 272 px (padrão) | ![fechado](fechado-272px.png) | ![aberto](aberto-272px.png) |
| 300 px | ![fechado](fechado-300px.png) | ![aberto](aberto-300px.png) |
| 380 px | ![fechado](fechado-380px.png) | ![aberto](aberto-380px.png) |

Fechado e aberto lado a lado:

![comparativo](comparativo.png)
