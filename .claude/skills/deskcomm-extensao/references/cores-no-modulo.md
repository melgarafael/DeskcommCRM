# As cores do CRM no seu módulo

**Vale só para o módulo conectado** (perfil `connected`): a tela é uma página sua, na sua origem, e o
CRM a mostra num quadro. O pacote `declarative` não tem código nem tela, então não tem cor para
receber: os cards dele já saem nas cores do CRM.

Não há biblioteca para instalar. São duas mensagens de `postMessage` e variáveis CSS.

## Como funciona

1. O módulo manda `{ type: "module:request-theme" }` ao CRM, uma vez.
2. O CRM responde com `host:theme` e manda outra a cada troca de tema claro/escuro, de aparência ou
   de marca, enquanto a página estiver aberta.

Quem não pede não recebe. Um módulo que já existia continua recebendo as mensagens de antes, com os
mesmos campos.

```json
{
  "type": "host:theme",
  "theme": "light",
  "tokens": {
    "background": "#eef5fb",
    "surface": "#ffffff",
    "surface_elevated": "#e9f1f8",
    "text": "#0b2238",
    "text_muted": "#4f6579",
    "border": "#dbe7f1",
    "accent": "#187db3",
    "accent_text": "#ffffff",
    "success": "#41673f",
    "warning": "#875a1a",
    "error": "#8a3a2e",
    "radius": "10px"
  }
}
```

Os valores acima são ilustrativos. A mensagem chega como **texto JSON** (`JSON.parse(evento.data)`);
o módulo envia **objetos**.

## Os tokens

Cor é sempre `#rrggbb`, opaca. O raio é sempre em `px`. Os doze vêm juntos ou a mensagem não vem.

| Token              | Onde usar                                         |
| ------------------ | ------------------------------------------------- |
| `background`       | fundo da página                                   |
| `surface`          | cartões, campos, janelas                          |
| `surface_elevated` | faixa ou linha em destaque sobre a superfície     |
| `text`             | texto principal                                   |
| `text_muted`       | texto secundário, sobre `background` ou `surface` |
| `border`           | divisória e contorno decorativo                   |
| `accent`           | botão principal, link, seleção                    |
| `accent_text`      | texto e ícone **em cima** de `accent`             |
| `success`          | texto e ícone de estado bom                       |
| `warning`          | texto e ícone de atenção                          |
| `error`            | texto e ícone de erro                             |
| `radius`           | cantos de botões, campos e cartões                |

Fundo suave de estado se deriva: `color-mix(in srgb, var(--crm-error) 8%, var(--crm-surface))`.

**Ignore o nome que você não conhece.** A lista pode crescer; os nomes de hoje não mudam de sentido.
A lista em vigor é o `temaSchema` de `lib/modulo/ponte.ts`.

`host:context` também leva `brand.primary_color`, com o mesmo valor de `accent`. Serve a quem só
quer a cor de ação.

## Exemplo pronto

[`pagina-com-as-cores-do-crm.html`](pagina-com-as-cores-do-crm.html) é uma página inteira em HTML,
CSS e JavaScript puros. Copie, troque `ORIGEM_DO_CRM` e sirva em `/embed`. Ela:

- confere a origem **e** a janela antes de ler a mensagem, e envia só para a origem do CRM;
- valida cada valor antes de virar variável CSS (`--crm-background`, `--crm-text`…);
- tem **reserva** nos dois temas. Um CRM anterior a este recurso ignora o pedido em silêncio: o módulo
  segue recebendo `theme` por `host:context` e usa a reserva.

Se o módulo atende mais de um CRM, o servidor dele preenche `ORIGEM_DO_CRM` com o endereço da
instalação que abriu a página. Nunca use `"*"` nem aceite qualquer origem.

## O que não é refletido

- **CSS personalizado da instalação:** não muda as cores que o módulo recebe. A tela de Marca recusa
  uma folha que redefine os tokens do CRM (`--color-bg`, `--color-accent`…), e regra sobre elementos
  (`button { … }`, sombra, fonte, espaçamento) não chega: o módulo recebe valores, nunca CSS.
- **Fonte, sombra, densidade, gradiente da casca e cores do menu** não fazem parte do contrato.
- **Contraste:** as aparências do CRM são medidas para texto legível nas combinações da tabela. Um CSS
  personalizado pode quebrar isso, na tela do CRM e na sua. Não combine tokens fora do uso indicado.

## Antes de publicar

1. Abra o módulo no tema claro, troque para o escuro com ele aberto e confira texto, campos e botões.
2. Em Configurações › Aparência, aplique outro modelo e repita.
3. Abra a página fora do CRM: ela deve ficar legível só com a reserva.
