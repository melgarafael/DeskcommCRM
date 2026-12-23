# Layout HTML das propostas

Cada modelo da organização pode guardar `proposal_templates.layout_html`.
HTML vazio mantém o PDF padrão. O editor existente em Configurações →
Propostas → Modelos permite colar HTML, enviar um arquivo e vincular imagens
pelo nome do arquivo (com ou sem `./` na frente, inclusive em `url()` no CSS).
Um modelo com HTML pode ter zero seções de texto. Para remover o HTML e
voltar ao PDF padrão, é preciso manter ou acrescentar uma seção de texto.
A ferramenta `crm_preparar_proposta` e a lista de campos no editor consultam
as variáveis do HTML ativo para orientar o briefing, inclusive quando há
seções de texto guardadas para o PDF padrão.

## Mapeamento dos campos

A seção **Mapear campos do HTML** encontra elementos marcados com
`data-field="nome"` e placeholders como `{{nome}}`. Para cada um, a pessoa
escolhe um campo do cliente, da proposta ou do negócio, inclusive campos
personalizados dos funis. A escolha vira `{{client.name}}`, `{{lead.chave}}`
ou outra variável canônica dentro do HTML. Não há uma segunda tabela de
mapeamento: salvar/reabrir, prévia e envio leem o mesmo conteúdo. Unidades
em volta de um placeholder, como `%` ou `kWh`, são preservadas. Um marcador
repetido aplica o vínculo a todas as suas ocorrências; um placeholder solto
permanece independente mesmo quando usa a mesma variável de um marcador.

O parser do editor não insere o HTML no DOM e não executa scripts nem busca
imagens. Scripts e formulários de um editor manual devem sair da versão
para impressão. As fórmulas do editor manual não são executadas: valores
calculados devem vir dos dados do negócio, conforme a fase própria do PRD.

Os marcadores mapeados recebem `data-fit-text="true"`. O renderizador aplica
apenas seu ajuste fixo de fonte para largura e altura disponíveis, com limite de elementos e iterações, após
carregar as fontes e usar o CSS de impressão. JavaScript do HTML continua
desativado. Classes e cores do template continuam definidas pelo autor.

## Limites e armazenamento

- HTML: até 2 MB, profundidade até 128. Script, eventos HTML, frames,
  formulários e URLs externas são recusados; não há execução de JavaScript.
- Imagens separadas: de 1 a 20 arquivos por envio, nomes únicos, até 5 MB
  somados com os recursos já usados pelo HTML. PNG, JPG, GIF, WebP e SVG
  validado; o tipo vem dos bytes, não do `Content-Type` declarado.
- Imagens base64 também são extraídas ao salvar o modelo. Fontes base64
  permanecem no HTML e entram na soma de 5 MB. SVG passa pelo validador de
  HTML e seu limite; não admite scripts nem recursos externos.
- Imagens ficam no bucket privado `proposta-layouts`, com caminho
  `<organization_id>/<uuid-v4>.<extensão>`. O HTML guarda referências `cid:`;
  não guarda URLs assinadas que possam expirar.
- O servidor lê os objetos com prefixo da organização autenticada e os
  incorpora antes de mandar o HTML ao renderizador. Não aceita caminho,
  organização ou bucket escolhidos pelo cliente. O bucket não concede
  acesso direto por policy; só o service role usado por essas operações.
- O HTML expandido não pode passar dos 8 MB do socket. Repetir a mesma
  imagem pode atingir esse teto mesmo quando o arquivo original cabe.

POST `/api/v1/settings/proposal-templates/recursos` recebe multipart com
`layout_html` e uma ou mais partes `imagens`. Exige sessão manager+, módulo
de propostas ligado e suporte com escrita; usa `lerCorpoComTeto` antes de
materializar o multipart. Devolve `{ data: { layout_html } }` e audita
`proposal_template.resources_uploaded`. Falha parcial remove o lote enviado.
Arquivo sem uso não é gravado.

O vínculo é concluído ao salvar o modelo. Fechar o editor depois do upload,
ou falhar ao salvar o modelo depois do upload, pode deixar arquivos órfãos.
Não há varredor automático nesta entrega. Eles são privados e limitados por
envio, mas consomem disco; apagar um modelo também não remove recursos,
pois versões e outros modelos podem compartilhar referências. Não se deve
apagar arquivos apenas por comparar o HTML antigo com o novo.

## Renderização e envio

Prévia do modelo e montagem da proposta usam `incorporarRecursosDoHtml`.
Em produção, `gerarPdfDoHtml` chama o serviço `proposta_pdf` pelo socket Unix
compartilhado. O serviço usa a imagem publicada do app, sem rede, credenciais
ou volumes de dados do app. A4, fundos de impressão e CSS `@page` são usados.
A imagem inclui Liberation e DejaVu para famílias tipográficas comuns como Arial.
O serviço usa o próprio tmpfs para o cache de fontes, mantendo o restante
do sistema de arquivos somente leitura.
Sem HTML, permanece `renderDocumentoPdf`.

Os valores entram com escape. Campos ausentes aparecem como `[a definir]`;
a regra de prontidão existente governa a trava de envio. O snapshot do envio
guarda o HTML preenchido com as imagens já incorporadas, junto das seções.
Erro de validação usa `validation_failed`; falha de geração usa
`internal_error`, sem detalhe do storage ou do Chromium para o cliente.

## Prova

- Unitários de recursos: prefixo por organização, tipos, limite agregado,
  expansão de imagens repetidas, validação do HTML e rollback.
- `tests/e2e/propostas-renderizador.spec.ts` roda com o Chromium do Playwright
  no CI e prova PDF, ajuste de texto e bloqueio de JavaScript/rede local.
- Invariantes: `proposta-layout-html-storage.test.ts` e isolamento dos modelos
  contra o banco aplicado pelo baseline, incluindo segunda aplicação.
- Tela: `pnpm exec playwright test --config=playwright.propostas.config.ts`,
  com app + `proposta_pdf` da imagem completa já rodando e Supabase local.
  O config reaproveita o ambiente protegido de E2E e não sobe outro app no host.
  Esta jornada está em `FORA_DO_CI`: o job atual não provisiona o renderizador.
- Evidência e limites da medição devem ser anotados no relatório de revisão;
  um PDF no Mac não certifica o socket ou a imagem Linux.
