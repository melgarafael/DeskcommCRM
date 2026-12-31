# Layouts de extensão (issue #5977)

Layout pronto de terceiro aqui é **contrato**, não código no núcleo e não fork: o
pacote nomeia uma disposição de uma lista fechada do host, a organização escolhe
qual usar e a tela escolhida aplica somente a disposição. Cores continuam sendo
assunto do tema da extensão (`theme.apply`) e da marca da empresa.

## O que uma extensão declara

No manifesto (`format_version: 1`, perfil `declarative` ou `data`):

```json
{
  "permissions": ["navigation.inbox", "layout.apply"],
  "contributions": {
    "crm_cards": [/* ... */],
    "layout": { "id": "inbox-em-trilho" }
  }
}
```

- `layout.apply` precisa estar em `permissions`; um layout declarado sem a
  permissão é recusado na compatibilidade.
- `contributions.layout` aceita apenas `{ "id": "<disposição>" }`, com
  `id` de `LAYOUTS_DE_EXTENSAO` (`lib/extensions/layout.ts`). Não existe campo
  de CSS, seletor ou HTML: o pacote nunca fornece estilo.
- O perfil `connected` não contribui layout (nem card, nem tema).

## Como a organização escolhe

A escolha mora no `configuration` do vínculo
(`organization_extensions.configuration.layout`), a mesma casa de `theme`:

```json
{
  "density": "comfortable",
  "show_description": true,
  "layout": "inbox-em-trilho"
}
```

- A tela `Extensões › cartão da extensão` mostra o campo **Disposição da
  extensão** apenas quando o manifesto declara `contributions.layout`.
- "Nenhuma (padrão do produto)" remove a chave `layout` do `configuration`.
- `layoutAplicavel` só aplica quando uma única extensão ativa oferece a mesma
  disposição que a organização escolheu. Empate ou escolha que o manifesto não
  oferece vira `null` — o padrão do produto.

## O exemplo: Inbox em trilho

`inbox-em-trilho` é a Inbox com a ficha do contato nascendo recolhida no trilho
de `2.75rem` que a tela já sabe desenhar (#3004). A página da Inbox lê a
disposição no servidor (`lib/extensions/layout-da-organizacao.ts`) e passa
`layoutDeExtensao` ao `InboxLayout`, que usa a disposição na primeira pintura e
publica `data-layout-de-extensao` na grade. Nenhuma cor é alterada.

A disposição é o **ponto de partida**, não uma trava: a escolha da pessoa vence
a da organização. Quem abriu ou recolheu a ficha pelo botão tem o cookie
`inbox_painel_recolhido` gravado (`"0"` ou `"1"`), e a página só deixa a
disposição da extensão decidir quando esse cookie está ausente (doc de decisão
535, opção A).

O pacote de exemplo que usa o gancho é
`extensoes/exemplos/deskcomm/inbox-em-trilho-1.0.0.json`: um card que explica o
arranjo e a disposição `inbox-em-trilho`, desligada de fábrica. Ele é o
consumidor real que a ADR-0005 (D10) exige, é validado pelo schema do host em
`tests/unit/layout-de-extensao-gancho.test.ts` e foi o pacote instalado na prova pela
tela de 18/12 (catálogo local admitido pela tela; resultado registrado no PR #6488).
Fica fora de `extensoes/pacotes/` (o catálogo oficial) porque um host anterior a
este contrato recusa o catálogo inteiro ao ver a permissão `layout.apply`.

## Limites desta fatia

- Lista fechada atual: `inbox-em-trilho` (tela `inbox`).
- Outras telas (menu em trilho, por exemplo) entram depois acrescentando a
  disposição no mapa `TELA_DO_LAYOUT` e a variante na tela correspondente.
- Tela de terceiro como ponto substituível aberto continua fora, conforme a
  decisão de produto da ADR 0005 (D7, com a emenda de 18/12 que admite este
  contrato); este é o caminho conservador.
