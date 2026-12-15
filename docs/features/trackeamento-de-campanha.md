# Trackeamento de campanha, conjunto, anúncio e posicionamento

Quem opera tráfego pergunta "de onde veio este lead?" em quatro níveis — campanha, conjunto, anúncio e posicionamento — e a ficha do contato responde nos quatro, quando a origem atravessa até o CRM.

Este documento descreve o desenho inteiro: as três fontes de tráfego que chegam ao WhatsApp, o que cada uma precisa, e como configurar.

## As três fontes, e o que cada uma precisa

| Fonte | Como a origem chega | O que o operador faz |
|-------|---------------------|----------------------|
| **Campanha de conversão para WhatsApp** | `referral` nativo no webhook (`ctwa_clid`, `source_id`) | nada — é automático |
| **Formulário na página** | POST direto ao webhook; `lib/webhooks/inbound.ts` aceita qualquer chave `utm_*` | põe as UTMs nos campos do formulário |
| **Página com botão de WhatsApp** | só o TEXTO da mensagem atravessa | escolhe um dos dois transportes abaixo |

**Por que a terceira fonte é diferente, e a razão é física.** O link `wa.me` não fala com o CRM: ele abre o aplicativo no aparelho da pessoa, e o servidor nunca vê aquele clique. A única coisa que chega depois é o texto da mensagem — por isso a origem tem de viajar dentro dele.

Os dois modos ingênuos não funcionam, e isso é medido, não suposto: `wa.me?utm_campaign=x` não chega (só o `text` viaja pelo sistema operacional, sem cookie nem referrer), e UTM escrita em texto solto é ignorada de propósito — o texto é do cliente, e aceitá-lo faria qualquer pessoa forjar atribuição.

## Os dois transportes do texto

Ambos funcionam, nenhum está depreciado, e a diferença é quem monta o marcador.

### `[ref:XXXXXX]` — o endereço de captura (recomendado)

O botão da página aponta para um endereço do próprio CRM em vez do `wa.me`. O servidor guarda as UTMs, gera um código de seis caracteres e redireciona para o WhatsApp com esse código no texto:

```
Olá! Vim pelo site. [ref:K7M2P9]
```

Onze caracteres na mensagem, e **nenhum script na página**. É o mesmo mecanismo que o produto já usa para capturar o `gclid` do Google Ads.

### `[dk1:<base64url>]` — o código auto-contido

A página monta o marcador com as UTMs dentro dele, em base64url. Não precisa de servidor no meio, e por isso continua sendo a saída para quem não pode mudar o destino do botão — ao custo de cerca de 200 caracteres visíveis na mensagem do lead e de um script na página, porque o marcador tem de ser gerado **por visitante**: dois visitantes vindos de campanhas diferentes não podem sair com o mesmo marcador, e link estático não gera nada.

O contrato está em `lib/leads/origem-do-site.ts`.

## Por que o ref precisa passar pelo servidor

A pergunta natural é "por que não deixar o código pronto dentro do link".

```
João  clica (Black Friday)  → precisa de um código, ligado a Black Friday
Maria clica (Dia das Mães)  → precisa de OUTRO código, ligado a Dia das Mães
```

Um link é texto parado: entrega o mesmo valor a todo mundo. Para o código nascer no clique, alguma coisa tem de executar naquele instante — ou um script na página (o `[dk1:]`) ou um redirecionamento pelo servidor (o `[ref:]`).

O que NÃO precisa nascer por visitante são as UTMs: elas podem estar fixas na URL colada, quando cada campanha tem sua página ou seu botão.

## Como configurar o endereço de captura

1. Em **Configurações → Conversões**, seção "Quem chegou pelo site", escolha o número de WhatsApp e o texto que a pessoa vai enviar. O texto precisa manter o campo do código.
2. Copie o endereço que a tela mostra.
3. Cole no botão de WhatsApp da sua página, no lugar do link `wa.me`.
4. No anúncio, ponha as macros de URL nos parâmetros: `utm_campaign`, `utm_adset`, `utm_ad` e `utm_placement`. O texto pronto está em **Configurações → Conversões → Links rastreáveis**, no bloco **Parâmetros de URL da Meta Ads**, com o botão **Copiar parâmetros**.

**Se a mesma página serve mais de uma campanha**, o botão precisa repassar os parâmetros que a página recebeu. Um `href` fixo não carrega UTM nenhuma: a conversa entra, e sem origem. A alternativa é o anúncio apontar direto para o endereço de captura, sem página no meio.

## O que a ficha do contato mostra

Primeiro que existir vence, da esquerda para a direita:

| Linha na tela   | Chaves lidas, em ordem                      |
|-----------------|---------------------------------------------|
| Origem          | `utm_source` → `ad_platform` → `source`     |
| Campanha        | `utm_campaign` → `campaign_name`            |
| Conjunto        | `utm_adset` → `adset_name`                  |
| Anúncio         | `utm_ad` → `ad_name` → `ad_title`           |
| Posicionamento  | `utm_placement`                             |

Linha sem valor não aparece: um travessão em cinco linhas seguidas lê como defeito de cadastro, não como "este contato não veio de anúncio".

Quando a origem foi **deduzida pelo horário do clique** (ver abaixo), a linha Origem ganha o aviso *"Provável: deduzida pelo horário do clique. A mensagem chegou sem o código do link."* — chave `origem_inferida_por: "horario"` no `source_metadata`.

## Quando o cliente apaga o código

**É uma opção da empresa, e vem DESLIGADA de fábrica** (doc de decisão 259). Liga em **Configurações → Conversões → Links rastreáveis**, na chave *"Deduzir a origem do site pelo horário do clique"* (`organizations.settings.conversions.site_origin_by_click_time`; ausente = desligada). Desligada, a Origem continua sendo só o que tem prova, e a ingestão nem consulta os cliques.

O código viaja no texto, e o cliente pode apagá-lo ao editar a mensagem. Com a opção ligada, para o **link rastreável**, a ingestão tenta então o horário: contato **novo** (primeira mensagem de entrada, e criado **depois** do clique), **sem** origem nenhuma (nem anúncio, nem site), e um clique de link rastreável **sem dono** nos últimos 10 minutos (`JANELA_DO_CLIQUE_MINUTOS`) para o **mesmo número** que recebeu a mensagem → o contato recebe a origem daquele clique, marcada como dedução.

- **É palpite, não prova.** Quem clica e desiste, ou o cliente antigo que usa o botão (a mensagem dele não é a primeira, então o clique fica sem dono), deixa um clique órfão; o próximo contato novo no mesmo número, dentro da janela, herda aquela campanha sem nunca ter visto o site.
- **Quem já estava na base não entra.** Contato importado, cadastrado à mão ou criado pela API é mais velho que o clique: a primeira mensagem dele não o transforma em "veio do site", e o `source` que ele tinha fica. Só contam os cliques anteriores à criação do contato (`cliquePrecedeOContato`). Com o `[ref:]` no texto ele ganha a origem normalmente, porque aí é prova.
- **Dedução nunca vira conversão.** A leitura de atribuição (`lerAtribuicao`) trata `origem_inferida_por: "horario"` como sem atribuição, mesmo quando o `utm_source` do clique é da Meta: a etapa e a venda desse contato não são informadas à plataforma.
- Com mais de um clique candidato, vale o mais recente, mas só as UTMs em que todos concordam: "veio do site" é certo, "de qual campanha" só sem dúvida.
- **O código vence a dedução.** A dedução grava só o `contact_id` no clique e deixa `matched_at` nulo; quem chegar depois com o `[ref:]` daquele clique ainda o consome.
- **Quando o código prova outro dono, a dedução é desfeita.** O `casarClickRef` lê quem tinha reservado o clique e chama `desfazerOrigemDeduzida`: o contato do palpite volta ao `source` de antes (`origem_inferida_source_anterior`), perde as chaves de origem e as UTMs, e o card que copiou a origem perde o `source`, o metadata e a etiqueta "Site". O que já saiu por causa do palpite (webhook do card que nasceu) não volta.
- **Fora de propósito:** o clique do Google Ads (o `gclid` vira conversão, e conversão não se manda por palpite) e o endereço de captura sem link rastreável.
- Ligada, o caso comum — nenhum clique pendente — custa uma consulta por mensagem sem código; a chave é lida com memo de 30 s por organização.

## O `fbclid` e o `fbc`

Quando o anúncio da Meta leva à página, a URL chega com o `fbclid`. Ele é o **identificador do clique**, não um rótulo de campanha, e tem regra própria:

- **Atravessa inteiro, até 512 caracteres, ou não atravessa.** O script do site (`public/rastreio/v1.js`) e o servidor (`normalizarUtm`) usam o mesmo teto dos identificadores do Google. Os rótulos (`utm_*`) continuam cortados em 200; o `fbclid` nunca é cortado, porque um pedaço dele parece válido e não casa com clique nenhum.
- **O `fbc` e o `fbp` entram na estampa da origem.** Quando o clique trouxe o cookie `_fbc` válido do Pixel da Meta (capturado pelo `public/rastreio/v1.js` e guardado em `meta_ads_click_refs.query_raw`), ele vence o `fbc` remontado pelo `fbclid` quando o clique não tem `fbclid` ou quando a cauda do cookie (tudo depois do terceiro ponto) é igual ao `fbclid` do clique ou a `<fbclid>.<sufixo>` da biblioteca de parâmetros da Meta (`2` a `8` caracteres de `[A-Za-z0-9_-]`, mantido sem alteração e sem reduzir o teto de 512 do `fbclid`); se o cookie ainda apontar para um clique antigo, vale o `fbc` remontado do `fbclid` atual (#5391). O cookie `_fbp` válido (do navegador, não do clique — também aceitando o sufixo opcional `.<2 a 8 de [A-Za-z0-9_-]>` sem alteração) é gravado como `fbp`. Para contato restringido fora do formulário (recusa de marketing, bloqueio, anonimização ou contato pessoal), nenhum dos dois cookies sai; o `fbc` montado a partir do `fbclid` continua saindo. Para contato restringido, o horário do `fbc` remontado é o da chegada da mensagem (`origem_capturada_em`), e não o do clique. Sem cookie `_fbc` compatível, o `fbc` continua sendo montado no formato `fb.1.<instante em ms>.<fbclid>` a partir do `fbclid` e do instante em que o servidor viu o clique pela primeira vez (`created_at` do clique no `[ref:]`, ou a leitura do código no `[dk1:]`). É esse par `fbc`/`fbp` que a etapa e a venda levam à Meta como identidade de quem veio pela página, junto do telefone em hash.
- **Contato estampado antes da #5190** tem só o `fbclid` no metadado; na hora do envio o `fbc` é montado com `origem_capturada_em`. Um `fbclid` antigo com exatamente 200 caracteres pode ter sido cortado e fica sem `fbc`: segue só com o telefone.
- **Origem deduzida pelo horário não ganha `fbc` nem `fbp`.** O clique ali pode ser de outra pessoa, e identidade não se manda por palpite.
- O envio continua `system_generated` (decisão da #2317, em `lib/plataformas-de-anuncio/meta/conversions.ts`). O script lê apenas `_fbc` e `_fbp` válidos de `document.cookie` na hora de montar destinos da Meta e links rastreáveis (nunca no Google); não grava cookies nem dispara evento de Pixel.
- **Evento da etapa para quem veio pela página (#5190):** nas regras por etapa da Meta (**Configurações → Conversões**), cada etapa ligada oferece a escolha opcional **Para quem veio pela página do anúncio** (`meta_event_da_pagina`, migration 9695), que começa aceitando `Lead` e vem vazia por padrão (**O mesmo evento**). Com `Lead` selecionado, contatos vindos da página enviam `event_name = "Lead"` mantendo `action_source = "system_generated"` (requer conexão direta da Meta; sem ela vira pendência `evento_fora_do_canal`), enquanto contatos do clique-para-WhatsApp continuam recebendo o evento principal em `business_messaging` e nunca `Lead`. "Veio pela página" é a origem do **primeiro contato** com o anúncio — a mesma que o CRM já usa nos envios à Meta, nos eventos de etapa e na venda — e inclui o link com `utm_source` da Meta e o formulário do site (#2317, `ad_click_source: "site"`). O evento registrado para a tentativa fica salvo no retrato (`ad_conversion_dispatches.meta_event_name`) e é o que o reprocessamento usa; trocar o evento da etapa vale só para os próximos movimentos.

## IP e navegador do clique da Meta

As duas rotas públicas de captura da Meta (`/api/v1/anuncios/meta/[org]` e `/api/v1/rastreio/[id]` no ramo da Meta) gravam o IP e o navegador de quem clicou diretamente na linha do clique (`meta_ads_click_refs`), para enriquecer os eventos enviados à Conversions API da Meta (#5391):

- **O que é gravado:** o endereço dedicado da Meta (`/api/v1/anuncios/meta/[org]`) grava sempre `client_ip_address` (IPv4, IPv6 ou IPv4 mapeado `::ffff:a.b.c.d` como chegou à rota, validado como `inet` por `ipDoClienteParaInet`; identificador de zona `%`, notação CIDR `/` e valores inválidos viram `null`) e `client_user_agent` (somente ASCII imprimível `0x20` a `0x7E`, de 1 a 512 caracteres após `trim`, descartado para `null` fora disso sem nunca cortar). No link rastreável (`/api/v1/rastreio/[id]`), IP e navegador só são gravados quando o clique traz evidência de clique na Meta (`fbclid` na requisição ou `fbc` válido — `fbp` sozinho é cookie de navegador e não conta como evidência de clique): tráfego orgânico sem `fbclid` nem `fbc` válido (mesmo com `fbp`), páginas sem `fbclid` nem `fbc` válido ou links marcados como Google por UTM sem auto-tag e sem `fbclid` nem `fbc` válido (inclusive com `fbp`) continuam gravando o clique e as UTMs sem IP nem navegador; já um link orgânico com `fbclid` válido ou o caso misto de UTM do Google sem auto-tag que chega com `fbc` válido (e sem `gclid`/`gbraid`/`wbraid`, que mantêm precedência do Google) gravam IP e navegador. O ramo do Google com auto-tag não grava essas colunas. O casamento (`casarClickRef`) e a estampa não carregam nem copiam IP ou navegador para `contacts.source_metadata`.
- **Leitura no envio:** `fbc` e `fbp` continuam vindo do primeiro toque gravado na ficha do contato, enquanto IP e navegador vêm em par do clique casado mais recente do contato dentro de 90 dias que tenha IP ou navegador (`organization_id`, `contact_id`, `matched_at` preenchido, `created_at` dentro de `RETENCAO_IDENTIDADE_DO_CLIQUE_DIAS_PADRAO`, ordenado por `matched_at desc, created_at desc, id desc`, `limit 1`), apenas no ramo Meta de página/ref (CTWA e Google não mudam). O envio nunca usa clique com mais de 90 dias, mesmo que o expurgo ainda não tenha passado. Cliques reservados pela dedução por horário ficam de fora. O campo que faltar nesse clique fica ausente, sem completar pela ficha nem por outro clique. Sem nenhum clique elegível com identidade, vale o que já existir em `source_metadata`. Contato restringido (anonimizado, bloqueado, pessoal ou com recusa de marketing) não leva IP nem navegador. Erro de leitura na tabela de cliques não derruba o envio e registra o aviso sem o valor do IP; em recusa ou erro remoto da Meta, corpos JSON nunca vão brutos para `ad_conversion_dispatches.detail` (só entram campos de texto já decodificados e redigidos, ou um diagnóstico local sem texto remoto), corpos não-JSON têm ocorrências de IP, navegador, `fbc` e `fbp` trocadas por `[redigido]` (inclusive na forma `encodeURIComponent`). Após a redação e a substituição de surrogates isolados por U+FFFD, o trecho vindo da Meta tem teto de 400 unidades UTF-16, preservando os pares. Os prefixos locais de HTTP 429, HTTP 500 e de classificação de limite de chamadas entram depois desse corte. Erros de rede ficam fora desse teto.
- **Por quanto tempo:** 90 dias a partir do clique — um clique com mais de 90 dias já não é lido no envio nem mantém identidade após o expurgo. O cron diário `data-retention` chama `fn_expurgar_identidade_do_clique_vencida` em lotes para redigir `client_ip_address`, `client_user_agent` e `fbc` e `fbp` do clique (em `query_raw`) tanto nos cliques vencidos quanto nos cliques ligados a contato já anonimizado (`is_anonymized = true`), preservando a linha, o token, as UTMs e o `fbclid`.
- **Como sai na anonimização e na exclusão:** quando `contacts.is_anonymized` vira verdadeiro (`AFTER UPDATE OF is_anonymized`) ou quando o contato é excluído (`BEFORE DELETE`, migration 9681), o gatilho `fn_lgpd_limpar_identidade_do_clique` redige imediatamente `client_ip_address`, `client_user_agent` e `fbc` e `fbp` do clique (em `query_raw`) nos cliques já ligados ao contato na organização naquele instante (casados e reservados), evitando que o clique fique solto até os 90 dias após a exclusão; eventual clique ligado ao contato depois da virada da flag tem a identidade redigida na próxima rodada diária do `data-retention`. A cópia de `fbc` e `fbp` na ficha (`contacts.source_metadata`) sai pela anonimização, e o token, as UTMs e o `fbclid` ficam.
- **Como aparece na cópia de dados do titular (LGPD):** a exportação do titular (`data.json`, em `lib/lgpd/export-collector.ts`) inclui os cliques da Meta casados com o contato em `meta_ads_click_refs` (`matched_at` preenchido), com data de criação, data de casamento, UTMs, `fbclid`, `fbc`, `fbp`, IP e navegador (o bloco só entra quando o contato tem clique casado; o PDF não muda). A reserva da inferência por horário (`contact_id` sem `matched_at`) fica de fora: é palpite e pode ser o clique de outra pessoa.
- **`IP_DO_CLIENTE_HEADER` atrás da Cloudflare:** com `REVERSE_PROXY=cloudflared`, o `docker-compose.cloudflared.yml` já declara `IP_DO_CLIENTE_HEADER=cf-connecting-ip` no serviço `app`, pois só atrás da borda da Cloudflare esse cabeçalho é confiável. Não preencha a variável no `.env` (o `.env.example` explica o motivo). Sem o túnel, a variável fica ausente e vale o primeiro salto do `x-forwarded-for` que o Caddy do kit escreve.

## Limites declarados

- **A origem vale só na PRIMEIRA mensagem do contato, e não sobrescreve o primeiro toque.** Testar com um número que já é contato antigo não estampa nada — parece defeito, é a regra funcionando. Quem chegou de anúncio pago primeiro mantém o anúncio pago; quem chegou do site primeiro mantém o site.
- Essa regra descreve a **atribuição exibida no contato**. O [LeadSubmitted por clique CTWA recebido](feature-a-leadsubmitted-ctwa.md) mantém um ledger separado: um novo `ctwa_clid` válido pode gerar outra conversão sem alterar o primeiro toque ou criar outro card.
- **Um ref só é consumido uma vez.** O mesmo texto encaminhado adiante não vira atribuição de quem o recebeu.
- **Posicionamento não existe no clique-para-WhatsApp.** A plataforma expõe *placement* só em breakdown de insights agregado, nunca por clique individual.
- **Falha de captura nunca vira tela de erro.** Todo caminho ruim do endereço de captura devolve o WhatsApp — sem o código, se for o caso. Clique de anúncio é dinheiro gasto: perder a atribuição é aceitável, perder o lead não.
- **O texto do cliente é entrada não confiável.** A lista de chaves aceitas é fechada (`CHAVES_DE_UTM`), com teto por valor (200 nos rótulos; o `fbclid` inteiro até 512) e teto do código inteiro (`TAMANHO_MAXIMO_DO_CODIGO`, 3400); o que não é chave de campanha não atravessa, por construção.

## Onde isto mora no código

| Peça | Arquivo |
|------|---------|
| Contrato `[dk1:]` e a lista de chaves | `lib/leads/origem-do-site.ts` |
| Mecanismo do código curto (gerador, padrão) | `lib/plataformas-de-anuncio/captura-de-clique.ts` |
| Par ref↔UTM (consumo) | `lib/plataformas-de-anuncio/meta/captura-de-clique.ts` |
| Par token↔gclid (Google Ads) | `lib/plataformas-de-anuncio/google/captura-de-clique.ts` |
| Endereço de captura de UTM | `app/api/v1/anuncios/meta/[org]/route.ts` |
| Endereço de captura de gclid | `app/api/v1/anuncios/google/[org]/route.ts` |
| Consumo na ingestão | `lib/channels/pos-entrada.ts` (`guardarOrigemDaPagina`) |
| Dedução pelo horário do clique | `lib/leads/origem-por-horario.ts` |
| Regra do `fbclid` e montagem do `fbc` | `lib/plataformas-de-anuncio/meta/fbc.ts` |
| Validação do navegador do clique            | `lib/http/navegador-do-cliente.ts`                       |
| Tela | `app/app/settings/conversoes/` |
