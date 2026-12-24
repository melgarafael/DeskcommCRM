# Doutrina de Versionamento

> Lei sobre o **número**: quem o decide, com que régua, e o que ele promete a quem já
> instalou. Complementa [`packaging.md`](./packaging.md), que trata de **como** o artefato
> chega ao disco do cliente — aqui trata-se de **o que o número diz** sobre o que chegou.
> Amarrada ao Definition of Done (`CLAUDE.md`).

| Se você quer… | Vá para |
|---|---|
| decidir se sua mudança é patch ou minor (major é do dono) | §A régua |
| saber por que não é você quem escolhe o número | §Ninguém escolhe o número |
| escrever o fragmento que o seu PR precisa trazer | §O fragmento |
| saber qual versão está publicada agora | §A versão em vigor |

---

## O princípio-raiz

A pergunta que decide o número **não é** *"o que mudou no código?"*. Tudo muda — essa
pergunta não separa nada, e uma régua que não separa nada devolve sempre a mesma resposta.

A pergunta é:

> **"O que o dono da VPS precisa fazer?"**

Porque o número não é um rótulo de esforço nem um troféu de tamanho: é uma **promessa
operacional** para alguém que vai rodar `bash update.sh` sem ler o diff, num servidor onde o
WhatsApp da empresa dele está atendendo cliente agora.

Quem lê o número é o operador, não o autor. A régua tem que ser escrita da cadeira dele.

---

## A régua

| O que acontece com quem já roda | Número |
|---|---|
| Não precisa fazer nada, e **nada que funcionava mudou de forma** | **patch** — `1.6.0` → `1.6.1` |
| Não precisa fazer nada, mas **ganhou capacidade nova** | **minor** — `1.6.1` → `1.7.0` |
| **Precisa agir**: editar `.env`, rodar comando, ou algo que existia sumiu / mudou de forma | **minor**, com o aviso `⚠️ Requer atenção` em destaque nas notas |

**Major só existe por decisão explícita do dono.** Palavras dele, em 07/10: *"Major update é
somente quando eu pedir. IA nem nenhum workflow decide isso! Mantenha seguindo com minor
update."* Nenhum fragmento produz major — nem `exige_acao`. Quem corta pede com `--major`
(`scripts/cortar-release.ts`) ou marcando o input `major` no "Run workflow" do `release.yml`,
e só quando o dono pediu.

O que protege o operador na linha de baixo é o **aviso**, não o número: o bloco
`## Requer atenção` do fragmento vira `### ⚠️ Requer atenção` na seção, e é isso que a tela de
atualização mostra antes do `update.sh`. Continua valendo a lei de `CLAUDE.md`, da doutrina de
packaging e do [ADR 0001](../adr/0001-packaging-e-distribuicao.md) — *bump que exige edição
manual não entra; vira issue com plano de migração* —, e o número dessa issue, quando sair,
é decisão do dono.

### Por que "comportamento visível" NÃO é a régua

Esta é a régua que estava em vigor, e ela é a causa mecânica do problema que originou este
documento. Escrita em voz alta no commit de release da v1.6.0 (`e9df4bae`):

> *"MINOR porque muda comportamento visível ao cliente final."*

**Um conserto de bug, por definição, muda comportamento visível ao cliente final.** Sob essa
régua todo conserto é minor, e o número perde a capacidade de distinguir "consertamos o que
estava quebrado" de "o sistema faz algo novo". Medido no histórico: **seis minors e duas
patches em trinta dias**, com `v1.4.0` → `v1.6.0` em três dias.

O caso da v1.6.0 é o mais instrutivo, porque o número **estava certo** — aquela versão trazia
os formulários do Respondi, capacidade nova de verdade. Ele estava certo **pelo motivo
errado**, justificado pelo conserto e não pela adição. Régua que acerta por acidente erra na
próxima.

### O teste de uma linha

Antes de escolher, escreva a frase que o operador vai ler na tela de atualização:

- *"Você não precisa fazer nada."* → **patch**
- *"Você não precisa fazer nada; agora o sistema também faz X."* → **minor**
- *"Antes de atualizar, você precisa…"* → **minor**, com `exige_acao` e o aviso em destaque

Se a terceira frase é verdadeira, o fragmento é `exige_acao` **mesmo que a mudança seja
pequena** — o custo que ele mede é o do operador, não o do autor. O número continua minor;
major só quando o dono pede.

### Valor novo num campo de SAÍDA não é "mudar de forma"

Decidido pelo dono do produto em 07/10, no PR #2114 (`crm_list_followups` ganhou o valor
`nao_disparado` em `situacao`):

- **Acrescentar** um valor a um conjunto fechado que o sistema **devolve** (enum de saída da
  API, de ferramenta do MCP, de payload de webhook) é **`capacidade_nova`** — desde que o
  fragmento avise, com o nome do campo e do valor, quem integra ("se a sua integração lê X,
  ela vai passar a ver também Y"), e que a descrição do contrato diga que valores novos podem
  aparecer.
- **Tirar ou renomear** um valor de saída é **`exige_acao`**: a integração que dependia dele
  quebra sem ter feito nada de errado.

O porquê: quem consome um conjunto de saída já tem de tratar o desconhecido, e o valor novo
costuma corrigir uma informação que antes era falsa (ali, "concluído" para um retorno que não
saiu). Sem a linha escrita, cada valor novo reabria a discussão de versão maior.

---

## Ninguém escolhe o número

O número é **calculado** a partir do que os PRs declararam, nunca digitado por quem está
cortando a release. A única entrada humana é o pedido de major, que é do dono e só sobe o
primeiro dígito — o número em si continua calculado. Isso não é preferência de estilo: é o que torna **impossível** a colisão
entre duas sessões de trabalho paralelas.

Enquanto a escolha era humana, ela dependia de ler `git tag` e somar um — e duas sessões que
leem a mesma lista no mesmo dia chegam ao mesmo número. O resultado medido está no commit
`ac9472c5`, escrito pela sessão que descobriu o estrago por acaso:

> *"A 1.4.1 está no CHANGELOG e NÃO tem tag."*

Uma sessão escreveu a seção da versão e nunca criou a tag. Como a tela de atualização mostra
**a seção da versão-alvo**, os dois avisos da 1.4.1 — um deles instruindo o operador a apagar
a conexão que estava funcionando — teriam desaparecido para quem pulasse direto para a 1.5.0.

Com o número derivado, a pergunta *"qual é a próxima versão?"* deixa de ter dono e passa a
ter **resposta**: é função do conjunto de fragmentos acumulados, e duas sessões que rodem o
cálculo obtêm o mesmo resultado porque olham para o mesmo conjunto.

### A tag nasce no CI

`git tag` na máquina de alguém é o ponto onde o número deixa de ser revisável. A tag é criada
pelo CI, a partir de um PR de release, e **só de um commit contido na `main`**.

Três razões medidas, todas com consequência no parque instalado:

1. **A tag é o gatilho de atualização de todo mundo.** `hostgator-setup-kit/agent.sh` faz
   `git fetch --tags` e `hostgator-setup-kit/update.sh` puxa a imagem **por número**. Tag
   errada não é erro cosmético de changelog: é o seletor do que cada VPS baixa.
2. **Uma tag `v*` de qualquer branch move o canal `stable`.** O workflow de publicação não
   testa se o commit está na `main`.
3. **Mover uma tag já publicada quebra a VPS e mente sobre o motivo.** O `git fetch --tags`
   do `update.sh` recusa a tag movida (`would clobber existing tag`) e sai com erro — que o
   script relata como *"não consegui falar com o GitHub"*. O operador fica no código antigo
   procurando um problema de rede que não existe.

Daí a regra que a doutrina de packaging já enuncia e esta reforça: **versão publicada é
imutável**. Corrige-se com `X.Y.Z+1`, nunca republicando o mesmo número.

---

## O fragmento

Todo PR que muda comportamento traz um arquivo em `.changes/`, e é ele que declara o impacto
e escreve o texto que o operador vai ler.

```markdown
---
impacto: nada_mudou     # nada_mudou | capacidade_nova | exige_acao
secao: corrigido        # adicionado | alterado | corrigido
titulo: A IA avisa o cliente antes de chamar uma pessoa
---

Quando o atendimento automático parava e a conversa ia para a fila humana, o
cliente não recebia mensagem nenhuma: ele falava, e ninguém respondia.
```

**O campo é o efeito, não o número** — e essa escolha é a régua inteira. Pedir
`impacto: minor` convidaria de volta exatamente o erro que este documento existe para
corrigir, porque "minor" é a *resposta*, e responder a resposta é o que se faz quando não
se tem a pergunta. `nada_mudou` não tem como ser respondido errado por quem sabe o que
fez. O número sai de `BUMP_DO_IMPACTO`, em `lib/release/fragmento.ts`, e a régua está
presa por valor no teste ao lado — inverter a tabela reprova o CI.

Quando `impacto: exige_acao`, o fragmento traz também um bloco `## Requer atenção` com o
que o operador precisa fazer; sem ele o fragmento é recusado, e o contrário também
(aviso com impacto mais brando). Quem emite o `### ⚠️ Requer atenção` que a tela procura é
o montador, uma vez só.

### A novidade para quem usa

O CHANGELOG fala com quem instala e opera. Quem USA o sistema (atendente, gestor) não lê o
CHANGELOG, e a mudança que o afeta chega sem aviso. O fragmento pode carregar, além do texto
do operador, uma frase para quem usa e a tela onde a mudança está:

```markdown
novidade: Agora dá para filtrar as conversas por etiqueta
novidade_es: Ahora puedes filtrar las conversaciones por etiqueta
novidade_en: You can now filter conversations by tag
tela: /app/inbox
```

`novidade` é a frase em pt-BR, de 15 a 140 caracteres. `novidade_es` e `novidade_en` são as
traduções, ambas opcionais. `tela` é a rota do catálogo de navegação que o link do modal abre.
Os campos vão no frontmatter, um por linha e sem comentário: o que está acima pode ser copiado
e colado como está.

- **`novidade` e `tela` andam juntos**; um sem o outro reprova. `novidade_es` e `novidade_en`
  são opcionais e só existem com `novidade`.
- **Texto puro, uma linha, sem o nome do produto.** Markdown chegaria cru ao modal, e a marca
  da instalação pode ser outra. Um `>` no meio da frase vale ("Configurações > Equipe"); no
  começo da linha, não, porque vira citação. A recusa diz qual caractere foi encontrado.
- **A `tela` precisa existir**: tem de ser uma rota `/app/...` de `NAV_CATALOG` (`lib/navigation/catalogo.ts`).
- **Chave desconhecida que comece com `novidade` ou `tela` reprova**, em qualquer caixa
  (`Novidade` também). Sem isso, `novidade_pt` ou `telas` seriam ignorados em silêncio e a
  novidade não chegaria a ninguém. **Chave repetida** no frontmatter também reprova.
- **O idioma do modal**: pt-BR e pt-PT leem `novidade`; `es` lê `novidade_es` e, se faltar, o
  português; os demais idiomas (en, fr, tr, zh-CN) leem `novidade_en`, depois `novidade_es`,
  depois o português.
- **`capacidade_nova` sem `novidade` não reprova**: `pnpm release:conferir` só avisa. Uma
  integração ou uma opção de instalação é capacidade nova que quem usa nunca vê.
- Fragmento sem os campos continua válido, como sempre foi.

No corte, `scripts/cortar-release.ts` grava as frases em `lib/novidades/novidades.json`
(formato 1: mais recente primeiro, no máximo 20 releases, sem versão repetida), no MESMO commit
do CHANGELOG, e o `release.yml` o inclui no `git add`. O app lê a versão em execução de
`APP_VERSION` e mostra, uma vez a cada pessoa, o modal "Novidades" com as releases entre a última
que ela viu e a instalada (`lib/novidades/selecionar.ts`). Quem nunca viu o modal (primeiro acesso,
navegador novo) recebe só a release cuja versão é igual à instalada, se ela existir no arquivo,
sem limite de dias: instalações próprias atualizam com semanas de atraso. Isso vale apenas quando a
organização terminou o onboarding (`organizations.onboarded_at`, em UTC) antes do dia da release; no
mesmo dia, depois ou sem a data, é instalação nova e o modal não abre. Sem registro e sem nada a
mostrar, a versão instalada é gravada em silêncio, para a atualização seguinte aparecer mesmo a quem
pular versões. Se a versão instalada não tem novidades, nada aparece. Cada item aparece só se a tela
estiver no menu da pessoa, o mesmo filtro da Ajuda.

**Custo novo no PR de release:** como `lib/novidades/novidades.json` entra na imagem, o PR de
release que o altera passa a acionar o build das imagens e as partes do e2e
(`scripts/pr-mexe-na-imagem.sh`), o que um PR de release só com `CHANGELOG.md` não fazia.

Para conferir o que os fragmentos de agora produziriam, sem escrever nada:

```bash
pnpm release:conferir
```

**O fragmento e o mapa da skill de operação.** A skill `deskcomm-operacao`
ensina ao operador onde fica cada tela, e um fragmento de `capacidade_nova`
costuma trazer tela ou botão novo. Por isso, quando um PR traz fragmento (ou
mexe no menu), o pré-voo e o CI conferem se toda tela do `catalogo.ts` está no
mapa da skill e AVISAM (nunca reprovam). O conserto é acrescentar a tela em
`references/mapa-da-interface.md` e rodar `pnpm skills:sync`. Comando:
`bash .agents/skills/deskcomm-operacao/scripts/conferir-mapa.sh`.

Três propriedades, e cada uma resolve um defeito medido:

- **Um arquivo por PR, nome único.** Dois PRs paralelos criam dois arquivos diferentes, e o
  conflito de merge deixa de ser possível *por construção*. Medido: **oito merges** com
  conflito real no `CHANGELOG.md`, todos concentrados em 25–26/08 — a mesma janela dos três
  minors em três dias.
- **Escrito por quem fez a mudança, quando fez.** O texto para de ser reconstruído do `git
  log` dias depois por quem não estava lá. Medido: **13 de 45** commits entre a v1.5.0 e a
  v1.6.0 não têm eco na seção da versão.
- **O impacto é declarado, não inferido.** Derivar de mensagem de commit não funcionaria
  aqui: medido, 94,4% dos commits sem merge seguem Conventional Commits, mas apenas 2,2% dos
  merges — e há **zero** marcações de breaking change em 2.639 commits, o que tornaria major
  inderivável.

### Por que não uma ferramenta pronta

`release-please` e `semantic-release` montam o changelog a partir de mensagens de commit.
Aqui isso não serve, e a razão é do produto, não de gosto: **o `CHANGELOG.md` é tela.**
`lib/system/changelog.ts` extrai a seção de uma versão e a rota de sistema a entrega ao dono
da VPS. É prosa longa em português — média de cerca de cem linhas por versão — escrita para
quem não leu o diff. Nenhum gerador produz isso a partir de `fix(scope): ...`.

O que se adota dessas ferramentas é a **ideia** — fragmento por PR, número derivado, release
por PR acumulativo —, não o gerador de texto.

---

## A versão em vigor

Não está escrita aqui, e isso é deliberado: afirmação de versão envelhece a cada release, e
foi assim que `AGENTS.md` passou seis minors dizendo `1.0.0`. Comando não envelhece:

```bash
git ls-remote --tags --refs origin 'refs/tags/v*' \
  | sed 's#.*refs/tags/v##' | awk '!/-/' | sort -V | tail -1
```

O `awk '!/-/'` descarta prerelease e tag de fork — o repositório carrega `v1.1.1-jmpo.1` e
`jmpo/v1.4.0`, que existem para **não** colidir com a numeração daqui.

E o `package.json` **não** é a fonte: ele segue em `0.1.0`, de propósito. A fonte é a tag
`v*` mais a seção do `CHANGELOG.md`.

---

## A vitrine

Toda versão publicada aparece na página de changelog da LP, nos três idiomas:
[deskcomm.com.br/changelog](https://www.deskcomm.com.br/changelog),
[/en/changelog](https://www.deskcomm.com.br/en/changelog) e
[/es/changelog](https://www.deskcomm.com.br/es/changelog), cada versão com página própria
(`/changelog/X.Y.Z`). É lá que quem ainda não instalou — e quem decide se atualiza — lê o que
mudou sem abrir o GitHub.

**Enquanto as três páginas não responderem 200, o parágrafo acima descreve o alvo e não o estado.**
Elas nascem num PR do repositório `deskcomm-site`, e o corte depende delas: com a vitrine fora do
ar, o passo abaixo reprova **toda** release depois de 35 tentativas, cerca de meia hora de espera. Quem for cortar confere
antes — o comando não envelhece, a frase envelheceria:

```bash
for p in /changelog /en/changelog /es/changelog /guias; do
  echo "$p: $(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "https://www.deskcomm.com.br$p")"
done
```

Quatro `200` e esta seção vale como está escrita. Qualquer `404` e a ordem é a inversa: a vitrine
entra no ar primeiro, o corte depois.

**Ninguém escreve release no site.** A LP (repositório `deskcomm-site`) lê o `CHANGELOG.md` da
`main` e revalida a cada 10 minutos. Então a regra de quem corta release não é "lembre de
atualizar a LP" — regra que não protege quem a escreve —, e sim:

1. **A seção entra no `CHANGELOG.md` pelo caminho normal** (fragmentos → PR de release). Uma
   seção que chegou à `main` de outro jeito também aparece: a LP lê o arquivo, não as Releases
   do GitHub. Foi o que salvou a v1.20.0, cuja tag foi criada à mão e nunca ganhou Release.
2. **O cabeçalho da seção é contrato.** `## [X.Y.Z] — AAAA-MM-DD`, subseções em `###`. O leitor
   da LP (`deskcomm-site/lib/changelog.ts`, outro repositório) usa a mesma expressão que
   `tests/unit/release-chega-na-lp.test.ts` cobra aqui. Mudar o formato é mudar os dois
   repositórios no mesmo movimento.
3. **O corte confere a consequência.** O último passo do job `cortar-tag` —
   *"A versão aparece na página de changelog da LP?"* — procura o link da versão nas três
   páginas em 35 tentativas, cerca de meia hora (até ~47 min se o site responder devagar), e **reprova** o job se ela não aparecer. Vermelho ali não quer
   dizer que a versão não saiu (tag, Release e imagens já foram conferidas antes); quer dizer
   que a vitrine não mostra, e isso se conserta na LP.
4. **O texto é escrito em português.** Em inglês e espanhol a página traduz a moldura, avisa que
   as notas estão em português e oferece a tradução do navegador. Traduzir a seção a cada
   release fica fora até existir quem revise a tradução — nota de versão com erro de tradução
   num `⚠️ Requer atenção` é pior que nota em outra língua.

Se o passo falhar, a ordem de investigação é: a LP responde? → o `CHANGELOG.md` da `main` tem a
seção com o cabeçalho certo? → o formato mudou sem o leitor da LP mudar junto?

**Depois de consertar a LP, não re-rode o job para conferir.** Um "Re-run failed jobs" roda no
mesmo commit, onde a tag já existe: a guarda de idempotência do passo `pendente` grava
`cortar=nao`, e este passo — como o das imagens — aparece como pulado. O job fica verde sem ter
olhado a LP. A conferência depois do conserto é à mão, com o laço de `curl … | grep -c` de
`triagem/TRIAGEM.md` (seção "Depois do merge, a versão sai"), nos três caminhos: `/changelog`,
`/en/changelog` e `/es/changelog`.

Três coisas fazem essa conferência à mão mentir, e as três mentem no sentido do susto:

- **Não basta trocar a URL.** O `href` procurado carrega o prefixo da própria página —
  `/en/changelog/X.Y.Z` na inglesa, `/es/changelog/X.Y.Z` na espanhola. Procurar o link do pt nas
  outras duas devolve 0 **com a versão listada**. O passo do `release.yml` monta o padrão com
  `${p}` justamente por isso; o laço da receita monta igual.
- **0 também é o que a página inexistente devolve.** Num 404 o corpo não tem o `href`, e o
  `grep -c` conta 0 igualzinho a uma página que existe e ainda não listou a versão — dois
  desfechos opostos com o mesmo número. Por isso a receita imprime o `http=` ao lado da contagem,
  e o passo do `release.yml` nomeia o status de cada página que faltou antes de reprovar.
  `http=404` é a vitrine fora do ar, e repetir não conserta.
- **Com `http=200`, 0 na primeira volta não é veredito.** A página revalida a cada 10 minutos e lê
  o `CHANGELOG.md` pelo `raw.githubusercontent.com`, que guarda outros 5: a versão aparece em até
  ~15 min, e é o próprio acesso que agenda a regeneração. Repita antes de concluir que a vitrine
  não mostra — é a mesma razão pela qual o passo do `release.yml` repete a sonda 35 vezes, e não
  duas.

---

## Os invariantes

1. **O número responde ao operador, não ao autor.** A pergunta é sempre o que ele precisa
   fazer.
2. **Ninguém digita o número.** Ele é calculado a partir dos fragmentos declarados.
3. **A tag nasce no CI, de commit contido na `main`.** Nunca da máquina de alguém.
4. **Versão publicada é imutável.** Conserto é `X.Y.Z+1`; nunca republicar o mesmo número.
5. **Todo PR que muda comportamento traz seu fragmento.** Sem ele, o texto que chega ao
   operador é reconstruído por quem não estava lá — ou não chega.
6. **Bump não pode exigir edição manual de arquivo na VPS.** Se exigir, vem com plano de
   migração e aviso `exige_acao`; major só se o dono pedir.
7. **Toda versão publicada aparece na vitrine.** A LP lê o `CHANGELOG.md`; o corte confere
   que ela chegou, nos três idiomas, e reprova quando não chegou.


## Identidade instalada e confirmação do host

O checkout que executa o kit não identifica as imagens em execução. O agente nativo
inspeciona app, worker e scheduler do compose correto, além da voz quando instalada.
Lê a revisão OCI e APP_VERSION da imagem imutável, não do env_file do container.
APP_VERSION localiza a tag; a tag é buscada do origin em namespace isolado e seu
commit precisa ser ancestral da revisão da imagem. Sem esses objetos/metadados,
a observação é parcial, nunca uma release confirmada por inferência. Um deploy
externo deve preservar também os objetos Git da fonte que gerou suas imagens.

A observação viaja pelo heartbeat autenticado existente em runtime_confirmation,
na mesma linha system_version. A API deriva cobertura, coerência e validade; o
host não escolhe um veredito livre. A confirmação vence em quinze minutos (três
batidas de cinco minutos); a data de coleta não pode ser renovada por um POST
posterior. Heartbeats antigos continuam aceitos e limpam uma confirmação anterior:
seu current_version é legado, explicitamente sem comprovação do conjunto executado.
Uma imagem sem healthcheck também não comprova saúde. Mudança durante a coleta,
serviço ausente, metadado não verificado ou revisões divergentes não viram sucesso.

Base oficial, revisão personalizada, release publicada, pedido de atualização e
confirmação são estados separados. O rodapé mantém a versão informada e o caráter
personalizado ao lado do aviso; os detalhes administrativos mostram revisão,
data e divergências. A comparação da release elegível usa a base executada, não
HEAD do monitor, mantendo os gates de imagens e comparação do kit. Instalação
personalizada exige conciliar patches antes de instalar imagens públicas, tanto
na rota de pedido quanto no consumo de pedidos antigos pelo host.

APP_VERSION sozinho não supera falha ou reversão. Uma reinstalação da mesma versão
pode superar uma falha quando houver observação posterior, completa, coerente e
vigente dos serviços, corroborada pela versão do processo que responde. Uma volta
confirmada para a versão anterior mantém sua explicação. Pedido bem-sucedido sem
confirmação continua sendo pedido, sujeito à janela nativa, nunca prova de execução.
Nada concede Docker ao app, amplia privilégios ou cria monitor/registro paralelo.
