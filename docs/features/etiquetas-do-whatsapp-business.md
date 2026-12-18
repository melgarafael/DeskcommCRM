# Trazer a base do WhatsApp Business para o CRM (etiquetas)

> Origem: issue #5296 (comunidade, post "Etiquetas WhatsApp Business"). Este é o
> passo a passo da **saída 1** — a instrução que faz as outras funcionarem. O que
> já está no produto e o que ainda não está aparecem separados, de propósito: o
> documento não promete sincronização que não existe.

Quem já usa o **aplicativo WhatsApp Business** costuma organizar a base por
etiquetas do próprio WhatsApp (por exemplo `Interessados`, `Clientes`,
`Novos contatos`). No Deskcomm essas etiquetas não chegam sozinhas: elas viram
**marcadores de contato** (o campo de etiquetas do CRM) por um destes caminhos.

## Antes de começar: o que "etiqueta do CRM" é

- A etiqueta do contato é um marcador de texto em minúsculas, com no máximo 40
  caracteres, e **cada contato aceita até 20** marcadores. O teto de 20 é o
  mesmo da planilha, do lote e da ficha — não é um número desta importação.
- Os dois caminhos abaixo **somam** etiquetas. Nenhum deles remove etiqueta que
  o contato já tem: a etiqueta que já estava fica, e a nova entra no fim.
- A campanha já filtra por etiqueta ("Com alguma destas etiquetas"), então a
  etiqueta é o que amarra a base trazida ao público do disparo.

## Caminho 1 — Importar etiquetas do WhatsApp (recomendado)

Para quem conectou o número por QR (a conexão que conversa com o **aplicativo**
WhatsApp Business) e quer as etiquetas **sem montar planilha**:

1. Abra **Contatos**.
2. Clique em **Importar etiquetas do WhatsApp**.
3. Escolha o número conectado, se houver mais de um, e confirme.
4. Leia o resumo: quantas etiquetas o aplicativo devolveu, quantas viraram
   marcador, quantos contatos receberam etiqueta nova e quantas conversas não
   têm contato no CRM.

O que este caminho faz e não faz:

- Lê as etiquetas do aplicativo e as conversas de cada uma, e **soma** a
  etiqueta aos contatos **que já existem** no CRM — casando pelo telefone.
- **Não cria contato**: conversa que ainda não é ficha no CRM é contada como
  "sem contato" no resumo e não vira cadastro. Traga esses contatos antes pelo
  caminho 2 ou por "Sincronizar agenda".
- **Não altera o WhatsApp**: nada é escrito no aplicativo, nenhuma etiqueta é
  criada ou removida lá. É uma leitura de mão única.
- Ignora as **listas embutidas** do aplicativo (Não lidas, Grupos, Favoritos,
  Leads): elas moram no mesmo lugar que as etiquetas, mas não são etiqueta de
  negócio e não viram marcador.
- Conversa de identidade `@lid` (número ainda não resolvido) não tem telefone
  para casar e também entra em "sem contato". Conversa de **grupo** é ignorada:
  não vira marcador e não aparece no resumo.
- Rodar de novo é seguro: a soma não repete etiqueta e não mexe nas que o
  contato já tinha.

## Caminho 2 — Planilha CSV com a coluna de etiquetas

Para base exportada/Organizada fora do aplicativo, ou para quem quer revisar
linha a linha antes de entrar:

1. Monte um arquivo `.csv` com cabeçalho. A coluna de etiquetas pode se chamar
   `etiquetas` ou `tags` (as duas são reconhecidas).
2. Separe as etiquetas de um mesmo contato por ponto e vírgula (`;`) — o `|`
   também é aceito. Exemplo de linha:
   `Maria Souza;+5511999999999;interessados;clientes` com o cabeçalho
   `nome;telefone;etiquetas`.
3. No Excel, salve como **CSV UTF-8**.
4. Em **Contatos**, clique em **Importar CSV**, escolha o arquivo e **marque**
   **Acrescentar etiquetas aos contatos que já existem**.
5. Leia o resumo: importados, já existentes com etiqueta acrescentada e quantas
   etiquetas foram somadas.

Com a opção **desmarcada** — o padrão —, o contato que já existe continua sendo
pulado como duplicado, exatamente como antes. Marcada, ele não é recriado e não
tem a lista trocada: as etiquetas da planilha entram junto das que ele já tem.

## Caminho 3 — Lote manual na lista de contatos

Para um ajuste pontual, sem arquivo e sem conexão:

1. Em **Contatos**, filtre ou busque quem você quer etiquetar.
2. Selecione os contatos (a caixa do cabeçalho seleciona os visíveis).
3. Na barra do lote, use **Adicionar etiqueta** e digite a etiqueta.

É o mesmo resultado dos outros dois caminhos, contato por contato — serve para
corrigir o que passou, não para trazer base grande.

## O que ainda não existe (saída 4)

**Não existe sincronização contínua** das etiquetas entre o WhatsApp Business e
o CRM. Os três caminhos acima são passadas pontuais: rodam no clique e não
voltam a olhar o aplicativo sozinhos.

A sincronização nos dois sentidos é **decisão de produto** em aberto na issue
#5296: quando o mesmo contato tem etiquetas diferentes dos dois lados, **qual
lado manda**? Sobrescrever o CRM com o WhatsApp apagaria organização feita na
tela; sobrescrever o WhatsApp com o CRM apagaria a organização feita no
aparelho; unir os dois nunca remove etiqueta e transforma qualquer remoção em
impossível. Enquanto essa resposta não existir, o produto não escreve no
aplicativo — e é por isso que a importação é só de leitura.

## Como conferir depois de importar

- Em **Contatos**, filtre por etiqueta e conte os contatos: o número precisa
  bater com o "contatos com etiqueta" do resumo.
- Abra a ficha de um contato importado: as etiquetas antigas continuam lá, com
  as novas no fim da lista.
- Em **Campanhas › Nova**, escolha "Com alguma destas etiquetas" e a etiqueta
  trazida: a prévia deve mostrar o mesmo público.
