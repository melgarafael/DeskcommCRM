# Aviso de quem administra a instalação e não tem organização (#6682)

Prova de tela do #6682 (Refs #6513), levado à `main` pelo #7016.

- **De onde vieram:** geradas pelo CI, em `tests/e2e/primeiro-acesso-sem-organizacao.spec.ts`,
  [run 51562484188](https://github.com/melgarafael/DeskcommCRM/actions/runs/51562484188), parte 1,
  no commit `5d66e2ff2a`, em 24/12/2026. Nenhuma foi editada.
- **Quem está logado:** um administrador da instalação sem nenhuma organização.

## O aviso

A frase e o link "Gerenciar organizações" aparecem inteiros nas duas larguras e nos dois idiomas.
O teste também confere que o link vai para `/admin/tenants` e que não sobra link para `/get-started`.

| Tela | Português | Inglês |
|---|---|---|
| Inbox, 1280 px | [inbox-1280-pt.png](inbox-1280-pt.png) | [inbox-1280-en.png](inbox-1280-en.png) |
| Inbox, 390 px | [inbox-390-pt.png](inbox-390-pt.png) | [inbox-390-en.png](inbox-390-en.png) |
| Configurações, 1280 px | [configuracoes-1280-pt.png](configuracoes-1280-pt.png) | [configuracoes-1280-en.png](configuracoes-1280-en.png) |
| Configurações, 390 px | [configuracoes-390-pt.png](configuracoes-390-pt.png) | [configuracoes-390-en.png](configuracoes-390-en.png) |

## O caminho depois do link

1. [tenants-1280-pt.png](tenants-1280-pt.png): `/admin/tenants`, com a organização que já existe na
   lista e o botão "Novo tenant". A captura saiu antes de a busca filtrar; por isso há seis linhas.
2. [acompanhar-1280-pt.png](acompanhar-1280-pt.png): a confirmação para acompanhar a organização, em
   somente leitura.
3. [dentro-da-organizacao-1280-pt.png](dentro-da-organizacao-1280-pt.png): dentro da organização, sem
   o aviso. A lista de conversas ainda estava carregando na hora da captura.

## O que estas capturas não provam

- Espanhol e francês.
- O caminho depois do link em 390 px ou em inglês: ali o teste só confere que `/admin/tenants` abre.

Em inglês, "Selecionar org" e a descrição de alguns cartões de Configurações aparecem em português.
O #6682 não mexe nesses textos.
