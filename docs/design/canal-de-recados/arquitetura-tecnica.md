# Canal de recados: arquitetura técnica

Status: desenho final, implementado; o canal saiu dormente na versão 1.173.0 e passou a funcionar na versão que trouxe as chaves do mantenedor (`grep -n -A3 "CHAVES_EMBUTIDAS:" lib/recados/chaves.ts`). Sobe junto com `prototipo.html` (o desenho visual), nesta pasta. O que ficou de fora ou mudou está marcado em C15.
Repositório conferido: `main` em `b58a6b80e5` (21/12/2026). Todo caminho:linha abaixo foi relido nessa revisão.

Marcas: **[visto]** = li no arquivo, com caminho:linha · **[medido]** = executei e vi a saída · **[suposto]** = inferência ou fato externo que não medi.

---

## A. Resumo

1. **O que é.** A equipe do projeto publica um arquivo de recados. Cada instalação o **busca**, ninguém o empurra, e só quem administra o sistema vê o conteúdo. Há dois tipos de recado: **avisos** (correção, segurança, versão) e **oportunidades** (conteúdo comercial de parceiros). Na tela, cada recado ganha **uma faixa no topo, uma vez**, e depois mora numa gaveta aberta por um ícone no cabeçalho. Quem escolhe a faixa é o servidor; quando desenhá-la (topo livre ou não) é a tela.
2. **Onde fica o arquivo.** Um JSON estático no GitHub, num repositório público de nome neutro (`melgarafael/recados`). Nada de servidor, painel ou fila nova.
3. **Autenticidade.** O arquivo leva uma ou mais assinaturas Ed25519. As chaves públicas vão embutidas na imagem, com papel de **uso** ou **reserva**. Só a reserva revoga. Há um piso anti-replay: arquivo mais velho que o último aceito não vale, seja de quem for a assinatura. Quem só tem permissão de push no repositório não consegue publicar nada.
4. **Quando busca.** Sob demanda: no máximo **uma vez a cada 6 h**, e só quando quem administra abre o sistema. **A primeira busca só sai depois de a faixa de estreia ter aparecido no topo** (em qualquer aparelho), e só se a pessoa pediu para ver ou se passaram 24 h sem que ela desligasse.
5. **Desligar.** Há uma **chave geral** e duas chaves por tipo. Toda escolha feita pela tela grava as três. Um tipo novo herda a chave de Oportunidades. No `.env`, qualquer valor que não seja vazio nem `ligado` desliga e trava. Se a leitura falhar, nada é buscado.
6. **O leitor manda.** Aviso não carrega comercial: seu link só vai para uma **lista fechada de endereços compilada no produto**, e aviso crítico só para tela interna. Oportunidade só vai para um endereço da lista. Recado sem validade, ou com validade acima de 90 dias, é descartado. Há limites de quantidade e de frequência. Sem nenhuma confirmação válida em 72 h, nada é mostrado.
7. **Conteúdo é dado.** Texto puro, sem HTML, sem markdown e sem transformar endereços em link. Recado não tem vídeo (o vídeo existe só na apresentação, que vem dentro do produto).
8. **Zero migration.** Escolhas, estado da estreia e das faixas, as marcas de cada recado (anunciado, visto, dispensado), pisos e revogações ficam em linhas de `platform_config`, tabela que já existe. O conteúdo fica na memória do processo.
9. **Quem vê.** Uma função única: administrador da instalação com escopo `full`, fora de sessão de suporte. Marca própria detectada (ou marca que não pôde ser lida) esconde as oportunidades. Se esconde também os avisos, é a decisão D1.
10. **Privacidade.** Quem recebe o pedido é o GitHub, que vê o IP do servidor e a hora (a hora em que o sistema foi aberto). A equipe não recebe nada e não conta instalações (recomendação D2).
11. **Raiz de confiança.** O ambiente de assinatura, que fica fora de qualquer máquina onde rode automação, e o histórico do produto, onde mora a lista de endereços.
12. **Fatia 1.** O verificador inteiro, a lista fechada, os limites, a regra da estreia e a chave geral. Esses vão na primeira imagem porque quem não atualiza fica com ela para sempre.

---

## B. O caminho de um recado

```
 AMBIENTE DE ASSINATURA (computador sem automação)        GITHUB (host sem confiança)
 ────────────────────────────────────────────────        ──────────────────────────
 fonte.json (texto revisado) ─► node recados.mjs assinar ─► v1/publicado.json ─push─► melgarafael/recados@main
                                 mostra título, texto e                                 servido por
                                 destino de cada recado;                                raw.githubusercontent.com
                                 só então pede a senha                                  (200 direto, max-age=300) [medido]
                                                                                │
 INSTALAÇÃO                                                                     │ GET fixo, sem cookie,
 ──────────                                                                     │ redirect: error, 5 s, ≤ 512 KB
 quem administra abre o sistema                                                 │
   └─ podeVerRecados(user)? ── não ─► nada é desenhado, nada é buscado          │
   └─ sim ─► GET /api/v1/system/recados                                         │
              ├─ leitura das chaves falhou ─► nada é buscado                    │
              ├─ chave geral, ou os dois tipos, desligados ─► nada é buscado    │
              ├─ estreia não cumprida ─► nada é buscado (só a faixa de estreia e a apresentação, locais)
              ├─ cache < 6 h ─► responde do cache                               │
              └─ senão (uma busca por vez) ─────────────────────────────────────┘
                     ▼
              verificador (C2): assinaturas → janela → revogação → piso → itens
                     ▼
              filtros de exibição: 72 h · validade · tipo × chaves · marca própria ·
                                   dispensado · limites (3 oport., 10 avisos)
                     ▼
              escolha da faixa (C5a): segurança > estreia > aviso > oportunidade (1×/7 dias)
                     ▼
              tela: faixa no topo (segurança e estreia empilham; as outras esperam o topo livre),
                    ícone no cabeçalho, gaveta; texto puro,
                    "abre www.hostgator.com.br ↗" ou "abre Configurações › Atualização"
                     ▼ (só por clique)
              navegador vai ao destino em nova aba, sem Referer
```

---

## C. Decisões

Cada decisão traz o que foi decidido, por quê, a alternativa descartada, a evidência e o risco que sobra.

### C1. Publicação, hospedagem e formato

**Decisão.** O arquivo publicado é `https://raw.githubusercontent.com/melgarafael/recados/main/v1/publicado.json`. Quem publica edita um `fonte.json` legível (agentes podem prepará-lo num PR), assina no ambiente de assinatura (C14) e dá push no resultado. O envelope é versionado **pelo caminho** (`v1/`). Um envelope novo só nasce se for inevitável, e a forma do pedido é cercada por teste (C15): mudar o caminho obriga a mudar a frase de privacidade no mesmo PR.

**Envelope** (o que a instalação baixa):

```json
{
  "assinaturas": [
    { "chave": "R1", "assinatura": "<base64, 64 bytes>" }
  ],
  "conteudo": "{\"formato\":1,\"emitido_em\":\"2027-01-12T13:00:00Z\",\"chaves_revogadas\":[],\"recados\":[...]}"
}
```

- `assinaturas` tem de 1 a 4 entradas. Cada uma assina os bytes UTF-8 de `"recados-v1\n" + conteudo`. O prefixo separa o domínio de uso da chave, e assinar a **string** dispensa canonicalizar JSON: o que foi verificado é exatamente o que será interpretado.
- Várias assinaturas permitem trocar de chave sem tirar a reserva da gaveta. Durante a transição, o arquivo sai assinado pela chave velha e pela nova.

**`conteudo` aberto, com o primeiro recado.** A apresentação do canal **não** é um recado do arquivo (C5): ela vem dentro do produto. O exemplo traz o convite e um aviso normal.

```json
{
  "formato": 1,
  "emitido_em": "2027-01-12T13:00:00Z",
  "chaves_revogadas": [],
  "recados": [
    {
      "id": "hostgator-programa-de-criadores",
      "tipo": "oportunidade",
      "titulo": "HostGator: grave vídeos sobre o sistema e ganhe comissão de VPS",
      "resumo": "Programa de criadores com link de afiliado, cursos de gravação e edição, e eventos para quem se destacar.",
      "corpo": "[texto final do recado: depende dos fatos da decisão D8]\nQuem publica este recado também ganha uma parte de cada VPS vendida pelos criadores. É assim que o projeto continua gratuito.\nO formulário de cadastro é da [QUEM RECEBE OS DADOS] e abre fora deste sistema.",
      "acao": {
        "rotulo": "Quero me cadastrar",
        "url": "https://www.hostgator.com.br/[CAMINHO-DO-PROGRAMA]?utm_source=recados&utm_medium=produto"
      },
      "publicado_em": "2027-01-12T13:00:00Z",
      "expira_em": "2027-04-12T13:00:00Z"
    },
    {
      "id": "versao-1-170-corrige-envio-de-midia",
      "tipo": "aviso",
      "gravidade": "normal",
      "titulo": "A versão 1.170 corrige o envio de áudio pelo WhatsApp",
      "resumo": "Se áudios enviados pelo sistema chegam sem som, atualize.",
      "corpo": "A correção já está publicada. Atualize em Configurações › Atualização do sistema.",
      "acao": { "rotulo": "Ver o que mudou", "url": "https://github.com/melgarafael/DeskcommCRM/releases/tag/v1.170.0" },
      "publicado_em": "2027-01-12T13:00:00Z",
      "expira_em": "2027-02-12T13:00:00Z"
    }
  ]
}
```

O recado de oportunidade **não é publicado** enquanto houver qualquer `[...]` em aberto (D8).

**Por quê.**
- O GitHub já faz parte do caminho de toda instalação pelo kit: o agente do host roda a cada 5 minutos (`hostgator-setup-kit/agent.sh:2`) e faz `git fetch` (`agent.sh:252`) [visto]. Hospedar ali não acrescenta mais um observador do IP do servidor.
- O repositório próprio de nome neutro serve a três coisas. A URL não leva a palavra da marca: uma constante com `deskcomm` em `app|components|hooks|lib|workers` reprova `tests/unit/branding.test.ts:397` [visto]. As permissões ficam separadas. E o histórico de publicações fica público (com o limite descrito em G).
- Uma release do GitHub no repositório do produto foi descartada: o kit lê `releases/latest` e só aceita tag `v[0-9]*` (`hostgator-setup-kit/_common.sh:4317,4337-4340`) [visto pelo mapa de bastidores]. Uma release de recados quebraria a comparação de versão.

**Alternativas descartadas.**
- Domínio próprio: faz a equipe receber o IP de cada instalação (C10).
- Ramo no repositório do produto: põe a marca na URL e o ramo desceria em todo clone.
- Painel de publicação: um arquivo resolve.

**Risco que sobra.** Se o GitHub ficar indisponível, nada novo aparece, e depois de 72 h nada aparece (C2, passo 13). O limite de taxa do `raw` não foi medido (H).

---

### C2. Autenticidade: as chaves e a regra de aceitação

**Chaves embutidas** (`lib/recados/chaves.ts`): lista de `{ id, papel: "uso" | "reserva", spki }`, com `id` em `[A-Z0-9]{1,8}` (ex.: `R1` de uso, `R0` de reserva). Verificação com `node:crypto`: `verify(null, dados, chavePublica, assinatura)`.
[medido] No Node 22 (mesma versão principal da imagem, fora dela): uma chave Ed25519 gerada e cifrada com senha (PKCS#8, `createPrivateKey({ key, passphrase })`) assina sobre `"recados-v1\n" + conteudo`. A verificação dá `true` no original, `false` com um espaço a mais, e a senha errada é recusada.

**Estado persistente do verificador** (C7): uma linha só, `RECADOS_VERIFICADOR`, com as **chaves revogadas** (conjunto, só cresce) e a **marca** de cada chave: o maior `emitido_em` de um arquivo aceito que ela assinou. A marca fica também para a chave que já saiu da imagem. As duas coisas moram na mesma linha porque mudam juntas: ou o arquivo vale e as duas andam, ou nada muda.

**Regra de aceitação, na ordem em que o verificador a executa:**

1. **Resposta.** Status 200, corpo de no máximo 512 KB lido em fluxo (passou disso, corta e recusa) e JSON válido. Qualquer falha resulta em estado **`indisponivel`** (neutro), e o cache não muda.
2. **Envelope.** Zod: `assinaturas` com 1 a 4 entradas `{ chave: string, assinatura: base64 de 64 bytes }` e `conteudo: string`. Falha resulta em **`ilegivel`** (neutro).
3. **Revogadas e marcas.** Lê o estado do verificador. Se a leitura falhar, para sem mudar nada (estado **`erro_interno`**).
4. **Classifica cada assinatura:**
   - chave fora da lista embutida → *desconhecida*, ignorada;
   - chave embutida e revogada → *revogada*, ignorada;
   - chave embutida e não revogada → verifica. Se confere, entra em **V**; se não confere, entra em **I**.
5. **Nenhuma assinatura válida (V vazio):**
   - havia alguma *inválida* (I) ou alguma *revogada* → **`recusado`**, estado de **segurança**: *"Um arquivo de recados foi recusado porque não pôde ser confirmado."* O caso coberto é o de alguém tentando publicar com chave errada ou com chave já revogada;
   - só havia *desconhecidas* → **`atualize`**, estado neutro: *"Atualize o sistema para voltar a receber recados."* O caso coberto é o da troca de chave em que esta imagem ficou para trás.
6. **Conteúdo.** Faz o parse de `conteudo` e aplica o Zod do arquivo: `formato`, `emitido_em`, `chaves_revogadas` (lista de ids) e `recados` (lista de até 30 itens, sem validar os itens ainda). Se `formato` for maior que 1 → **`atualize`**. Qualquer outra falha → **`ilegivel`**.
7. **Janela.** Se `emitido_em` for maior que agora + 24 h → **`recusado`**. Esse teto limita a 24 h o quanto uma chave comprometida consegue adiantar a própria marca; e o que ela adiantou sai da conta quando a reserva a revoga (passo 9).
8. **Revogação.** Só se V contém uma chave de papel **reserva**: cada id de `chaves_revogadas` que a instalação conhece (está na lista embutida, ou já saiu dela mas deixou marca) e que **não** assinou este arquivo passa a revogado, se o arquivo for aceito. Uma revogação vinda de arquivo sem a reserva é ignorada.
9. **Piso.** O piso é **um só**, para qualquer assinatura: a maior marca entre as chaves **não revogadas**, já contando as revogações do passo 8. O arquivo passa se `emitido_em ≥ piso`. Senão → **`replay`**: estado neutro, cache intocado, a última confirmação **não** é renovada, e nada do arquivo vale, nem a revogação que ele traz. **Igual passa**, porque é o mesmo arquivo de sempre, rebuscado a cada 6 h. **Mais velho não passa**, não importa qual chave o assinou.

   A marca de uma chave revogada sai da conta. É a única coisa que faz o piso descer, e só a reserva revoga.
10. **Grava**, numa escrita só e **antes** de aceitar: as revogações do passo 8 e a marca de cada `k` em V, sempre com `max`, nunca para trás (`marca(k) ← max(marca(k), emitido_em)`). A escrita só vale sobre o estado que foi lido: se outro processo do app gravou no meio, o estado é relido e o arquivo é verificado **de novo**, desde o passo 4, contra o que o outro deixou (até 3 vezes). A gravação é feita também quando nada muda (o mesmo arquivo rebuscado): é ela que confirma que o piso usado na verificação ainda é o do banco. Se a gravação falhar, ou se a disputa não acabar, o arquivo não vale (**`erro_interno`**) e nada muda.
11. **Itens.** Cada recado passa pelo Zod do item (C3). Item inválido é descartado sozinho e contado em `descartados`. Se dois itens tiverem o mesmo `id`, fica o primeiro.
12. **Aceita.** Guarda na memória o conteúdo, a hora da **última confirmação** e `descartados`. Se `emitido_em` passou do piso, ou se o arquivo revogou uma chave (conteúdo novo), audita `recados.recebidos`. O mesmo arquivo rebuscado não audita.
13. **Regra das 72 h** (aplicada a cada exibição, não na busca). Se a última confirmação tem mais de 72 h, nada é mostrado, e o estado passa a ser **`sem_confirmacao`**: *"Não foi possível confirmar os recados nos últimos 3 dias. Nada é mostrado até a próxima busca dar certo."* Esse estado é distinto de "Nenhum recado por enquanto". É a retirada que não depende de chave nenhuma.

Em `recusado`, `replay`, `atualize`, `ilegivel` e `indisponivel`, o que já está na tela continua sendo o último conteúdo confirmado, até a regra das 72 h. A tela mostra o estado. Auditoria: `recados.recusados`, só na **transição** para `recusado` (repetir a cada hora seria ruído).

**Por quê.**
- Um arquivo forjado chegaria a todas as instalações com o canal ligado, com um botão.
- Várias assinaturas evitam que a troca de chave mostre alarme falso nas instalações antigas.
- O piso é um só porque "mais velho não passa" é uma regra sobre o **arquivo**, não sobre quem o assinou. Com um piso para cada chave, o último arquivo de uma chave que não assinou o mais recente (a reserva, a chave antiga de uma troca) continuaria aceitável: o host poderia servi-lo de novo, o recado retirado voltaria, e cada busca renovaria a confirmação das 72 h.
- A conta é feita sobre uma marca **por chave**, e não sobre um número só, por causa da emergência (C13). Uma chave de uso comprometida consegue adiantar a data em até 24 h (passo 7), e a reserva precisa tirar essa data do caminho na hora, com um arquivo datado de agora. Tirar da conta a marca da chave revogada faz exatamente isso e não abre mais nada: as marcas das chaves que seguem valendo continuam barrando tudo que é mais velho que elas, e depois da revogação o canal segue com arquivos de agora.
- Um arquivo antigo da reserva não reabre o piso. Se as revogações que ele traz já foram aplicadas, ele não desce piso nenhum: vale a regra comum, e ele só passa se nada mais novo foi aceito depois dele. Se não foram, ele só passa por cima de arquivos assinados **apenas** pelas chaves que ele revoga, que é o que a reserva declarou sem valor.
- A gravação condicionada ao estado lido existe porque pode haver mais de um processo do app: uma escrita cega devolveria ao banco a marca que este processo leu antes, por cima da que o outro acabou de subir.
- A regra das 72 h tira tudo do ar mesmo que se percam as duas chaves.

**Alternativas descartadas.**
- Confiar só no TLS do host: põe a segurança inteira numa credencial de push.
- Hash de conteúdo, como nas extensões: dá integridade, não autenticidade.
- Assinar no CI: a chave passaria a morar na conta que ela deveria proteger.

**Risco que sobra.** Uma instalação nova de versão antiga, ou um banco restaurado de backup anterior a uma revogação, aceita a chave revogada até buscar o arquivo que traz a revogação. Uma instalação que nunca buscou aceita, como primeiro arquivo, qualquer arquivo validamente assinado que o host lhe sirva. As duas coisas ficam limitadas pela lista fechada (C3), pela validade de 90 dias e pelo piso, que só sobe dali em diante. O arquivo é reconhecido pelo `emitido_em`: dois arquivos diferentes com o mesmo instante, ao milissegundo, valeriam um pelo outro, e o assinador (C14) sempre usa a hora corrente. Quem controla o que o host serve consegue **reter** um arquivo mais novo, e a instalação segue mostrando o último que aceitou: isso atrasa um recado, não traz de volta o que saiu. Uma linha `RECADOS_VERIFICADOR` ilegível vale como linha vazia (com aviso no log) e é refeita no próximo aceite; recusar dali em diante calaria o canal até alguém consertar o banco à mão.

---

### C3. Conteúdo seguro por construção

**Decisão.** Um schema Zod do item, em `lib/recados/conteudo.ts`, e a lista fechada de destinos, em `lib/recados/destinos.ts`. As duas ficam **compiladas no produto**: um destino novo exige uma versão nova do produto, e o diff que o acrescenta fica no histórico do produto.

| Campo | Regra |
|---|---|
| `id` | `^[a-z0-9-]{3,64}$` |
| `tipo` | `"aviso"` ou `"oportunidade"`. **Tipo desconhecido descarta o item.** Um tipo futuro só aparece em versão que tenha a regra dele (C6) |
| `gravidade` | obrigatório em `aviso` (`"normal"` ou `"critico"`); recusado em `oportunidade` |
| `titulo` ≤ 90 · `resumo` ≤ 200 · `corpo` ≤ 3000 · `acao.rotulo` ≤ 40 | texto puro. Recusa caractere de controle (exceto `\n`), sobrescrita bidirecional (U+202A–U+202E, U+2066–U+2069) e U+200B–U+200F |
| `publicado_em` | ISO-8601 UTC. No futuro significa agendado: o recado ainda não aparece |
| `expira_em` | **obrigatório**, maior que `publicado_em` e no máximo **90 dias** depois. Sem ele, ou acima do teto, o item é descartado |
| `video` | **não existe** em recado. O campo presente descarta o item |
| `acao` | opcional. Se presente, o `url` precisa casar com a lista fechada **do tipo do recado** (abaixo). Senão, **o recado inteiro** é descartado |

**Lista fechada de destinos.** Cada entrada é um padrão completo, não só um domínio.

| Tipo | Destinos aceitos |
|---|---|
| `aviso` com `gravidade: "critico"` | **só tela interna**: o caminho exato `/app/settings/atualizacao` |
| `aviso` com `gravidade: "normal"` | a mesma tela interna, **ou** `https://github.com` com caminho `^/melgarafael/DeskcommCRM/releases/tag/v\d+\.\d+\.\d+$` ou `^/melgarafael/DeskcommCRM/security/advisories/GHSA-[a-z0-9-]+$`. **A raiz do repositório não entra**: ela mostra o link de parceiro (`README.md:40,93`) [visto] |
| `oportunidade` | `https://` + hostname **exato** + começo de caminho por segmento, por entrada. Primeira entrada: `www.hostgator.com.br` + `[CAMINHO-DO-PROGRAMA]` (D8). **Nenhum hospedeiro genérico de formulário** (Google Forms, Typeform e afins): nele, qualquer pessoa publica qualquer formulário |

Regras de forma, para URL externa:
- `protocol` é `https:`, sem usuário nem senha, sem porta, sem fragmento;
- o caminho não tem `%`, `..` nem `//`;
- a query só tem chaves `utm_source|utm_medium|utm_campaign|utm_content|utm_term`, com valor `[A-Za-z0-9_.-]{1,64}`;
- a URL tem de ser **idêntica à sua forma normalizada** (`new URL(s).href === s`). Com isso, o que foi assinado, o que foi comparado e o que vai no `href` são a mesma string.

[medido pela revisão adversarial] A comparação exata de hostname barra o homógrafo (que vira `xn--…`), o sufixo enganoso (`hostgator.com.br.exemplo.app`), o `%2e` e o ponto final. O que ela não barra, como o formulário de terceiro em host de vários donos ou o caminho qualquer em `github.com`, é justamente o que o casamento por caminho fecha.

**Limites do leitor** (aplicados na exibição, C2 passo 13 em diante):
- no máximo **10 avisos** visíveis (os de `publicado_em` mais recente);
- no máximo **3 oportunidades** visíveis (as mais recentes);
- uma oportunidade ganha **faixa no topo** no máximo **1 vez a cada 7 dias**. O instante da última faixa de oportunidade fica em `RECADOS_ULTIMA_FAIXA_OPORTUNIDADE_EM` (C7), gravado pelo servidor quando a tela avisa que uma faixa com oportunidade foi desenhada (C5a). Uma oportunidade nova dentro da janela entra na lista, só com o ponto vazado no ícone. O estado mora na instalação, e não no `publicado_em`, porque quem publica escolhe `publicado_em` e poderia furar a janela datando para trás.

**Renderização.**
- Nó de texto do React, com `white-space: pre-line`. **Zero** `dangerouslySetInnerHTML`, markdown ou linkify: uma URL escrita no corpo continua texto.
- O link externo é `<a target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">`. Sem isso, o `Referrer-Policy: strict-origin-when-cross-origin` do app (`next.config.ts:155`) [visto] entregaria ao destino o domínio do CRM do cliente. Precedente: `components/inbox/VideoCallButton.tsx:260` [visto].
- Ao lado do botão aparece o destino: o hostname, ou o nome da tela interna.
- **A instalação não acrescenta nada à URL.**

**O que a moldura do produto pode afirmar**, porque o leitor garante:
- "Ele só leva a telas deste sistema" (aviso crítico).
- A orientação "Desconfie de qualquer recado que peça senha ou mande colar um comando: o caminho de correção está sempre em Configurações › Atualização do sistema". Ela é verdadeira em todos os ramos por ser orientação, não promessa sobre o texto.

A moldura **não** pode afirmar "não é propaganda": o leitor não lê intenção.

**Regra de evolução do formato.** Campo novo **opcional** é ignorado pelo leitor antigo, porque o Zod descarta chave desconhecida. Por isso só pode nascer como campo opcional aquele que, ignorado, **mostra o recado a menos gente ou a ninguém a mais** do que deveria. Um campo que, ignorado, mostraria o recado a quem não devia exige `formato: 2`.

**Alternativas descartadas.**
- Lista por domínio apenas: deixa passar qualquer caminho de um host de vários donos.
- Lista no próprio arquivo assinado: quem tem a chave a muda.
- Markdown ou HTML sanitizado: amplia a superfície por estética.
- Embed de vídeo: o terceiro veria o IP antes do clique, e a CSP-alvo não tem `frame-src` (`next.config.ts:26-36`) [visto].

**Risco que sobra.**
- Texto comercial **sem link** publicado como `aviso`. Nenhum leitor distingue intenção: fica a revisão humana e o rastro público.
- Redirecionador aberto dentro de um destino permitido: não medido para o host do parceiro (H).
- A lista de destinos põe `github.com/melgarafael/DeskcommCRM` e o host do parceiro em `lib/`. O primeiro exige uma entrada em `MARCA_CONGELADA` (`tests/unit/branding.test.ts`, categoria `PROTOCOLO`), e os dois exigem declaração em `HOSTS_DECLARADOS` (`branding.test.ts:864`) [visto]. As categorias de host são conjuntos fechados. A proposta é criar a categoria `DESTINO_DE_RECADO`, com um teste que exige que ela seja **igual** à lista de `lib/recados/destinos.ts`. Assim, cada parceiro novo vira diff visível em dois lugares.

---

### C4. A busca

**Decisão.** Sob demanda, no servidor. `GET /api/v1/system/recados` chama `obterRecados()` em `lib/recados/busca.ts`:
- busca só se a regra da estreia (C5) e as chaves (C6) permitem, e se o cache tem mais de **6 h** e a última falha tem mais de **1 h**;
- **uma busca por vez** por processo (promessa em voo compartilhada);
- `fetch(ORIGEM, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5_000), headers: { accept: "application/json" } })`, com o corpo lido em fluxo até 512 KB;
- a rota espera a busca por no máximo 5 s. O que atrasa é o painel de recados (uma chamada do navegador), nunca a renderização da página.

[medido] O que esse `fetch` envia: `accept: application/json`, `accept-language: *`, `sec-fetch-mode: cors`, `user-agent: node`, `pragma`, `cache-control: no-cache` e `accept-encoding`. Sem cookie, sem versão do produto, sem identificador. Com a telemetria ligada (`SENTRY_DSN`), o SDK acrescentaria a todo `fetch` de saída do servidor os cabeçalhos `sentry-trace` e `baggage`, e o segundo leva a chave pública e a organização do Sentry de quem instalou: um identificador daquela instalação. Por isso este pedido roda fora da telemetria, num escopo sem cliente (`foraDaTelemetria` em `lib/recados/busca.ts`); `suppressTracing` não basta, porque suspende os spans e deixa os cabeçalhos. [medido] No SDK 11.27.0, contra um servidor HTTP local: `fetch` comum chega com os dois cabeçalhos; com `suppressTracing`, também; no escopo sem cliente, sem nenhum. O `raw.githubusercontent.com` responde `HTTP/2 200` sem `location` e com `cache-control: max-age=300`, então `redirect: "error"` não quebra o caminho normal.

**Diferente do molde `sync-model-catalog`.** Lista vazia é **válida**: é como a equipe tira tudo do ar. A sanidade está nos limites e na regra de aceitação (C2), não num piso de quantidade como o de `lib/ai/catalogo/models-dev.ts:86-96` [visto].

**Por quê.** Uma instalação que ninguém abre não faz nenhuma requisição. A busca não depende de imagem nova do `scheduler`, porque uma linha de cron só chegaria com ela: os crons moram em `docker/scheduler/entrypoint.sh`, por exemplo `:191` [visto]. E não há rodada vazia para auditar. O recado só serve para ser visto, e só quem administra o vê, com o sistema aberto.

**Alternativa descartada.** Cron diário: busca em toda VPS viva, inclusive as abandonadas, em troca de o recado chegar segundos antes.

**Risco que sobra.** Quando o processo reinicia, o cache some, e a próxima abertura busca de novo (uma requisição).

---

### C5. A estreia e as faixas do topo

**Decisão.** A apresentação do canal (texto, capa e vídeo) é **do produto**: é traduzível, funciona sem rede e não depende do arquivo. A estreia é uma **faixa no topo**, igual no computador e no celular. A regra usa só fatos que o servidor grava:

1. **Aviso exibido.** Quando a faixa de estreia é **desenhada de verdade** (ela empilha, ver C5a), em qualquer aparelho, ou quando a apresentação é aberta, o navegador chama `POST /api/v1/system/recados/estreia { evento: "aviso_exibido" }`. O servidor grava `RECADOS_AVISO_EXIBIDO_EM` **uma vez só**, com `gravarSeAusente` (`lib/instalacao/config.ts:278`) [visto]. Enquanto a faixa não foi desenhada, nada é gravado e o relógio das 24 h não corre.
2. **A busca só é permitida** quando uma destas condições é verdadeira:
   - **(a)** quem administra pediu para ver. Isso acontece de dois jeitos: `"Ver os recados"` na apresentação ou na lista vazia de estreia, que grava `RECADOS_PEDIU_PARA_VER_EM`; ou **ligar** uma chave em Configurações › Recados (a rota de preferências grava o mesmo `RECADOS_PEDIU_PARA_VER_EM` quando alguma chave passa de desligada para ligada **num pedido vindo dessa página**, `origem: "configuracoes"`, C12). Desligar uma chave deixando a outra ligada **não** conta como pedido: nesse caso vale a espera de 24 h. Os botões da faixa de estreia ("Manter só os avisos sobre o sistema", "Desfazer") também **não** contam, mesmo religando uma chave: a tela promete que "esse clique não adianta a busca";
   - **(b)** passaram **24 h** desde `RECADOS_AVISO_EXIBIDO_EM`, e a chave geral e algum tipo continuam ligados.
3. **Não liberam:** "Ver como funciona", o X da faixa de estreia (que se chama **"Fechar"** e só fecha), abrir Configurações e navegar pelo sistema.
4. **A faixa de estreia sai** quando é fechada no X (`evento: "estreia_fechada"`, grava `RECADOS_ESTREIA_FECHADA_EM`), quando a apresentação é aberta (`evento: "apresentacao_aberta"`, grava `RECADOS_APRESENTACAO_VISTA_EM` e, se ausente, `RECADOS_AVISO_EXIBIDO_EM`) ou 24 h depois de `RECADOS_AVISO_EXIBIDO_EM`, o que vier primeiro. Sai também quando alguém pede para ver (`RECADOS_PEDIU_PARA_VER_EM`, que ligar uma chave em Configurações grava): a faixa diz "nada é buscado até amanhã", e com o pedido a busca já pode sair. Não volta. O servidor a devolve como `faixa.tipo: "estreia"` (C12) enquanto nenhuma dessas quatro condições valeu.
5. **"Já buscou?"** é um fato gravado, não um estado da faixa: `RECADOS_PRIMEIRA_BUSCA_EM` é gravado (uma vez) **antes** de a primeira requisição sair, dê ela certo ou não. Se a gravação falhar, a requisição não sai, e isso não conta como tentativa: sem o registro, a tela diria "não chegou a buscar" de uma instalação que já buscou. É o que escolhe a frase da confirmação de "Desligar":
   - sem a linha: *"Recados desligados. Seu sistema não chegou a buscar nada."*;
   - com a linha: *"Recados desligados. Seu sistema não busca mais nada."*
6. **"Apresentação vista?"** escolhe para onde o ícone do cabeçalho abre a gaveta: na apresentação enquanto `RECADOS_APRESENTACAO_VISTA_EM` não existe, na lista depois.
7. Frase da tela (lista vazia de estreia e apresentação): *"Seu sistema só começa a buscar recados amanhã, ou antes, se você pedir para ver. Até lá, nada é buscado."* A faixa de estreia diz a versão curta: *"Nada é buscado até amanhã."*
8. Na **instalação nova**, o `install.sh` ganha uma linha informativa junto da pergunta de telemetria (`hostgator-setup-kit/install.sh:1666`) [visto]: o que o canal busca, que ele começa depois do aviso de estreia e onde se desliga. A regra de estreia é do app, então vale igual para atualização pela tela, `update.sh` e instalação nova.

**Por quê.** O próprio kit escreve que "automação não consente por ninguém" (`install.sh:1666-1676`) [visto]. O padrão ligado é decisão do mantenedor (D7), e esta regra é o que o torna defensável: nada sai antes de a pessoa ter tido a chance de recusar, e o servidor consegue provar isso. A faixa no topo existe em toda tela e em todo aparelho, então a chance de recusar chega também a quem só usa o celular.

**Alternativa descartada.** "Fim da primeira sessão": não é evento que o servidor observe. A aba fecha, o notebook dorme, a sessão dura semanas.

**Por que a estreia empilha.** Se a faixa de estreia esperasse o topo livre (C5a), o canal poderia nunca estrear. Duas faixas do produto não têm X: a de conexão caída, que fica enquanto houver canal caído (`components/app/ConexaoCaidaBanner.tsx:46`), e a de cobrança urgente (`components/cobranca/FaixaDaCobranca.tsx:58`) [visto]. Numa instalação com um canal de WhatsApp abandonado e caído, a faixa de estreia nunca seria desenhada, o relógio de (b) nunca começaria, e o canal ficaria mudo, **inclusive para avisos de segurança**, até alguém abrir a gaveta pelo ícone. Por isso a estreia empilha como a de segurança.

#### C5a. As faixas do topo

**Decisão.** O **servidor escolhe qual** faixa de recado existe; a **tela decide quando** desenhá-la. Nunca há duas faixas de recado.

Escolha (função pura `escolherFaixa(estado, agora)` em `lib/recados/faixa.ts`), na ordem:
1. **Segurança.** Há aviso crítico visível e **não aberto** (marca diferente de `visto`)? A faixa é a do mais recente. Enquanto ela existir, nenhuma outra é escolhida, nem depois de fechada no X.
2. **Estreia**, enquanto vale o item 4 acima.
3. **A faixa em exibição.** `RECADOS_FAIXA_EM_EXIBICAO` (`{ ids, desde }`) existe, `agora < desde + 24 h` e algum dos `ids` continua visível e não visto? É ela de novo, com o tipo e a contagem recalculados sobre esses ids. É isso que faz a faixa sobreviver a uma troca de tela, de sessão ou de aparelho sem virar outra.
4. **Novos.** Recados visíveis **sem marca**, tirando as oportunidades se `agora < RECADOS_ULTIMA_FAIXA_OPORTUNIDADE_EM + 7 dias`. Um só: `aviso` ou `oportunidade`. Mais de um: `contagem`, com quantos avisos e quantas oportunidades, no tom do tipo mais alto. Nenhum: sem faixa.

Uma faixa vencida (24 h) é esquecida na leitura seguinte; os recados dela continuam na gaveta, não vistos, com o ponto no ícone.

**Quando a tela desenha** (`components/recados/FaixaDeRecado.tsx`, montada **uma vez** em `FaixasDeCima`, entre `FaixaDaCobranca` e `FaixaDeVersaoNova`, `app/app/layout.tsx:481-483` [visto]):
- a de **segurança** e a de **estreia** são desenhadas sempre, empilhadas abaixo das outras. A de segurança usa `AvisoFechavel`, que fecha por sessão (`components/ui/AvisoFechavel.tsx:68-77`, `:112`) [visto]: volta na sessão seguinte até o aviso ser aberto;
- as outras são desenhadas **só com o topo livre**. O menor mecanismo, sem gerenciador novo: o componente sempre põe na pilha um invólucro vazio (altura zero) e lê, com `useSyncExternalStore` assinando um `MutationObserver` do elemento pai, se ele é o único filho da pilha. É o mesmo padrão que `AvisoFechavel` usa para o storage (`AvisoFechavel.tsx:106-110`) [visto], com o servidor respondendo "não livre", o que evita desenhar no HTML do servidor e descasar na hidratação. Funciona porque **toda** faixa do produto, inativa, não põe nada no DOM: `ImpersonateBanner.tsx:51`, `ConexaoCaidaBanner.tsx:46`, `SaldoDaIaBanner.tsx:31`, `AtualizacaoAgendadaBanner.tsx:38`, `FaixaDeVersaoNova.tsx:85`, `AvisoFechavel.tsx:112` (todas `return null`), e a de cobrança só é montada quando existe (`app/app/layout.tsx:481`) [visto]. A pilha já publica a própria altura e já empilha (`components/shell/FaixasDeCima.tsx:33-40`, `:48`) [visto]: a faixa nova empurra a casca sem mudança ali;
- se outra faixa aparece depois (as de saldo, atualização agendada e versão nova chegam por consulta assíncrona: `SaldoDaIaBanner.tsx:20`, `FaixaDeVersaoNova.tsx:38`) [visto], a faixa de recado comum some e volta quando o topo esvaziar, dentro das mesmas 24 h. Ela já contou como exibida.

**O que a tela avisa ao servidor**, só quando a faixa é desenhada de verdade (`POST /api/v1/system/recados/faixa`, C12):
- `exibida { ids }`: marca cada id como `anunciado` (se ainda sem marca), grava `RECADOS_FAIXA_EM_EXIBICAO = { ids, desde: agora }` se ela ainda não existe para esses ids, e, se algum id é oportunidade, grava `RECADOS_ULTIMA_FAIXA_OPORTUNIDADE_EM = agora`. O servidor só aceita os ids que ele mesmo escolheu na leitura corrente; qualquer outro é ignorado;
- `encerrada { ids }`: o X ou o "Ver". Apaga `RECADOS_FAIXA_EM_EXIBICAO`. Os recados continuam `anunciado`, isto é, não ganham faixa de novo.

A estreia usa a rota dela (item 1 e 4), não esta. A de segurança não chama `encerrada`: ela sai de vez quando o aviso é aberto (marca `visto`).

**Por quê.** A escolha no servidor faz "uma vez por recado" valer entre telas, sessões e aparelhos, e põe a regra dos 7 dias onde quem publica não a contorna. A espera no cliente é inevitável: só o navegador sabe se a conexão caiu agora ou se a faixa de versão nova acabou de chegar.

**Alternativas descartadas.**
- Gerenciador central de faixas (cada faixa se registrando num contexto): mexe nas seis faixas existentes para um caso que o DOM já responde.
- Regra só em CSS (`:has()` escondendo a faixa quando há irmãs): esconde, mas não sabe dizer ao servidor **quando** a faixa foi vista, e "enquanto espera não conta" depende disso.
- Marcar `anunciado` já na leitura: contaria como exibida a faixa que esperou o topo e nunca apareceu.

**Risco que sobra.**
- Uma faixa de recado comum pode aparecer por instantes e sumir porque outra faixa chegou depois. Conta como exibida, e volta com o topo livre dentro das 24 h.
- O mecanismo depende de "faixa inativa não põe nada no DOM". Uma faixa futura que renderize um invólucro vazio calaria todos os recados comuns. Uma cerca vigia (C15).
- Duas abas desenhando ao mesmo tempo podem gravar duas vezes; o efeito é a mesma faixa com `desde` alguns segundos diferente.

---

### C6. As chaves (interruptores)

**Decisão.** Três chaves em `platform_config`, com os valores `ligado` ou `desligado`: `RECADOS_GERAL`, `RECADOS_AVISOS` e `RECADOS_OPORTUNIDADES`.

Resolução de cada chave, nesta ordem:
1. leitura do banco falhou → **todas desligadas, nada é buscado**;
2. `.env` com **qualquer valor que não seja vazio nem `ligado`** → desligada, mesmo que o banco diga `ligado`, e a tela mostra a chave travada: *"Desligado por quem administra o servidor."* Vale para `desligado`, `off`, `false` e `0`, em maiúsculas ou não, e também para o valor digitado errado: quem escreveu algo ali quis desligar, e o que o sistema não reconhece cai do lado de não buscar. É a mesma regra da linha do banco (item 3), e a chave travada na tela deixa o engano à vista;
3. linha no banco → o valor dela (qualquer coisa que não seja `ligado` conta como desligado);
4. sem linha → **ligado** (o padrão). Só chega aqui quem nunca escolheu nada, porque a primeira escolha grava as três linhas.

Um `.env` com `ligado` (ou `on`, `true`, `1`) é ignorado: ele nunca religa o que alguém desligou pela tela.

Efetivo por tipo:
- `aviso` = geral **e** avisos;
- `oportunidade` = geral **e** oportunidades;
- **tipo novo** (numa versão futura): se for comercial e não tiver linha própria, herda o efetivo de oportunidades; e sempre exige a geral ligada. Um tipo novo nunca nasce ligado para quem desligou tudo.

**Toda escolha feita pela tela grava as três linhas**, com o estado efetivo atual mais a mudança pedida. Nenhuma linha fica para cair no padrão.

| Ação | Origem | Geral | Avisos | Oportunidades | Conta como pedido para ver (C5, a)? |
|---|---|---|---|---|---|
| "Desligar" (faixa de estreia) | `estreia` | desligado | desligado | desligado | não |
| "Manter só os avisos sobre o sistema" (faixa de estreia) | `estreia` | ligado | ligado | **desligado** | **não**, embora religue avisos |
| "Não receber mais oportunidades" (recado aberto) | `recado` | (como estava) | (como estava) | desligado | não |
| "Desfazer" | a do botão desfeito | volta exatamente às três linhas anteriores | | | não |
| Ligar avisos em Configurações, partindo de tudo desligado | `configuracoes` | ligado | ligado | **desligado** (não foi tocada) | **sim**: uma chave passou de desligada para ligada |
| Desligar oportunidades em Configurações, avisos ligados | `configuracoes` | (como estava) | (como estava) | desligado | não: nada passou a ligado |
| "Desligar tudo" | `configuracoes` | desligado | desligado | desligado | não |

A coluna "conta como pedido" é calculada pela rota de preferências, comparando o estado efetivo antes e depois, e só para `origem: "configuracoes"`. A origem vem do corpo do pedido: quem a declara é o próprio administrador, e o pior que uma origem falsa faz é adiantar a busca que ele mesmo poderia pedir com "Ver os recados".

**Estados resultantes:**

| Geral | Avisos | Oport. | Busca? | O que aparece |
|---|---|---|---|---|
| ligado | ligado | ligado | sim (depois da estreia, C5) | os dois tipos |
| ligado | ligado | desligado | **sim**, por causa dos avisos | só avisos. A tela diz: *"O sistema continua baixando o arquivo de recados para mostrar os avisos. Para não baixar mais nada, desligue tudo."* |
| ligado | desligado | ligado | sim | só oportunidades. A tela diz que avisos de falha de segurança não chegarão por aqui |
| ligado | desligado | desligado | **não** | nada. A memória é apagada |
| desligado | qualquer | qualquer | **não** | nada. A memória é apagada. A tela diz que avisos de falha de segurança não chegarão por aqui |
| leitura falhou | — | — | **não** | estado `erro_interno` |

**Por quê.** É assim que "Desligar tudo" vale também para o que ainda não existe e que "Nada religa sozinho, nem depois de uma atualização" é verdade. O `valorDaInstalacao` atual não serve: ele engole o erro de leitura e cai no `.env` (`lib/instalacao/config.ts:157-164`), e nele o banco sempre vence o `.env` (`lib/instalacao/config-resolve.ts:52-56`) [visto]. Precisa de uma função nova em `config.ts` que leia várias chaves numa consulta e devolva `"erro"`. O `lerLinha` privado (`config.ts:128`) já produz `"erro"` [visto]. Os recados também não entram em `CHAVE_DO_MODULO`, porque lá a linha ausente vale desligado (`lib/instalacao/modulos.ts:25`) [visto].

**Alternativa descartada.** Um arquivo por tipo: dobra a publicação, e quem desliga oportunidades continua buscando por causa dos avisos.

**Risco que sobra.** Restaurar um backup antigo restaura a escolha daquele dia. O backup é o banco inteiro (`hostgator-setup-kit/backup.sh:100`, `pg_dump`) [visto]. A página "Como funciona" diz isso.

---

### C7. Onde guardar

**Decisão: zero migration.** Tudo é linha de `platform_config` (`supabase/baseline.sql:99406-99430` [visto]: chave `^[A-Z][A-Z0-9_]{2,63}$`, `valor` texto, RLS sem policy, só service role).

| Grupo | Chave | Valor |
|---|---|---|
| Escolha | `RECADOS_GERAL`, `RECADOS_AVISOS`, `RECADOS_OPORTUNIDADES` | `ligado` / `desligado` |
| Estreia | `RECADOS_AVISO_EXIBIDO_EM`, `RECADOS_ESTREIA_FECHADA_EM`, `RECADOS_APRESENTACAO_VISTA_EM`, `RECADOS_PEDIU_PARA_VER_EM`, `RECADOS_PRIMEIRA_BUSCA_EM` | ISO-8601, gravado uma vez |
| Marcas | `RECADOS_MARCAS` | JSON `{"<id>":"anunciado"\|"visto"\|"dispensado"}`, por instalação, podado na escrita para os ids do arquivo atual. Só anda para a frente (`anunciado` → `visto` → `dispensado`); a única volta é o "Desfazer" de dispensar, que devolve a `visto` |
| Faixa | `RECADOS_FAIXA_EM_EXIBICAO` | JSON `{"ids":[…],"desde":"<ISO-8601>"}`; ausente quando nenhuma faixa comum está em exibição |
| Limite | `RECADOS_ULTIMA_FAIXA_OPORTUNIDADE_EM` | ISO-8601 |
| Verificador | `RECADOS_VERIFICADOR` | JSON `{"pisos":{"<ID>":"<ISO-8601>"},"revogadas":["<ID>"]}`, gravado só sobre o valor que foi lido (C2, passo 10). As linhas do formato anterior, `RECADOS_PISO_<ID>` e `RECADOS_CHAVES_REVOGADAS`, são lidas e somadas (vale a marca maior; revogada continua revogada) e não são mais escritas |
| Memória do processo | conteúdo confirmado, hora da última confirmação, estado e última falha | — |

**Por quê.**
- A tabela já tem o acesso certo e uma linha por chave, sem efeito colateral. O motivo de não usar `platform_settings` está em `lib/instalacao/modulos.ts:14-21` [visto]: criar a linha reabriria o cadastro.
- Há precedente de **estado gerado** guardado ali: `lib/ai/credenciais/host-siwc.ts:22` [visto].
- No rollback, código antigo sobre banco novo ignora as linhas. Na ida, a tabela existe desde a migration 0341.
- O conteúdo fica na memória porque ele só vale enquanto confirmado: depois de um reinício, a regra das 72 h e a busca o refazem.

**Alternativas descartadas.**
- Tabela nova, por pessoa: exige migration, apêndice e revoke para um caso raro (mais de um administrador `full`). Fica como caminho se pedirem: `recados_vistos(user_id, recado_id)`.
- `localStorage`: o "aparece uma vez" voltaria a cada navegador.
- `user_metadata`: viaja no JWT.

As três marcas por recado e as duas horas da faixa são o estado novo que a faixa no topo pede, e continuam cabendo em linhas de `platform_config`: os nomes respeitam o formato de chave da tabela, e o valor é texto. **Zero migration continua valendo.**

**Duas gravações juntas.** `RECADOS_MARCAS` é ler, alterar e gravar, e a gravação só vale se a linha ainda é a que foi lida (`trocarMarcas`, em `lib/recados/estado.ts`); se outro pedido gravou no meio, o pedido relê e refaz a conta, até 3 vezes. A primeira versão aceitava o risco de perder uma marca, contando que seriam "dois cliques simultâneos". A prova pela tela de 22/12 mostrou que não é raro: abrir a lista grava "visto" no mesmo instante em que a faixa desenhada atrás dela grava "anunciado", e em 4 de 6 rodadas o recado lido voltava como novo.

---

### C8. Quem vê

**Decisão.** Uma função única, `podeVerRecados(user)` em `lib/recados/quem-ve.ts`: `user.is_platform_admin && user.platform_admin_scope === "full" && !user.support`. Ela é usada pela faixa de recado (que não põe nem o invólucro na pilha para os demais), pelo ícone do cabeçalho, pelo cartão no hub de Configurações, pela página `/app/settings/recados` (`notFound()` para os demais) e pelas cinco rotas (403 `forbidden`, **sem busca**).

- `is_platform_admin` e `platform_admin_scope` vêm de `lib/auth/server.ts:590-591` [visto].
- O escopo `full` é a régua de escrita de `lib/auth/requirePlatformAdmin.ts:124` [visto]. O `support_readonly` é suporte, não dono.
- `!support`: em sessão de suporte, o administrador está dentro da tela de um cliente. O menu já esconde os itens de plataforma nesse caso (`components/shell/Sidebar.tsx:63`) [visto].
- **Não** se reaproveita o `is_owner` da checagem de versão, que é só `is_platform_admin` (`app/api/v1/system/version/route.ts:138-140`; `components/shell/VersionFooter.tsx:36`) [visto].
- Na prática, um platform admin só nasce pelo `scripts/bootstrap-owner.ts:253-256` (escopo `full`) ou por SQL, e a API de platform admins é só leitura (`app/api/v1/admin/platform-admins/route.ts:12-13`) [visto].

**Marca própria: falha fechada.**
- O sinal disponível é a heurística que já existe: nome ou logo diferentes do padrão (`marcaEhADoProduto`, `lib/branding.ts:106-108`) [visto].
- O leitor atual **esconde o erro**: `marcaDaInstalacao` (`lib/branding/instalacao.ts:337`) devolve `null` quando a leitura falha (`:344` e `:380`), e `marcaDaSaida` cai no padrão do produto (`lib/branding/saida.ts:228-237`) [visto]. Uma marca ilegível pareceria "do produto".
- **Mudança:** acrescentar `marcaDaInstalacaoOuErro()` em `lib/branding/instalacao.ts`, que devolve o `"erro"` que o `lerOuSemear` privado já produz (`instalacao.ts:383-386`) [visto]. O filtro faz `temMarcaPropria = (leitura === "erro") || !marcaEhADoProduto(resolverMarca([camadaDaInstalacao(linha), camadaDoAmbiente(env)], REGUA_DO_PRODUTO))` (`lib/branding/resolve.ts:455,558,599`) [visto].
- `temMarcaPropria` **esconde toda oportunidade**. Se esconde também os avisos (e evita a busca), é a decisão D1.

**Porta de navegação.** A página entra na allowlist de `tests/unit/navegacao-completude.test.ts`, com a mesma razão de fundo de `/app/settings/atualizacao` (`:51-52`) [visto]: o catálogo não modela "dono do servidor". Motivo a escrever: *"porta é o ícone de recados no cabeçalho (de 360 px para cima), as faixas do topo e o cartão Recados no hub de Configurações, os três desenhados só para quem passa em `podeVerRecados`"*. O cartão do hub **não** pode vir do catálogo com `minRole: "admin"`, como fez `servidor-mcp-externo` (`lib/navigation/catalogo.ts:1518-1527`) [visto]: aqui ele levaria o administrador de uma organização a um `notFound()`.

**O ícone no cabeçalho do celular.** Hoje o botão de tema sai do topo só abaixo de 360 px, por uma classe fixa (`components/shell/UserMenu.tsx:57`, `max-[359px]:hidden`), e o teste do topo do celular cobra exatamente isso (`components/shell/TopBar.celular.test.tsx:124-133`) [visto]. Com o ícone de recados, o tema passa a sair abaixo de **412 px** para quem vê o ícone, e o ícone sai abaixo de 360 px. Consequências técnicas:
- a classe do tema deixa de ser fixa: são duas strings literais (`max-[359px]:hidden` e `max-[411px]:hidden`), escolhidas por um booleano, porque o Tailwind só gera classe escrita por inteiro;
- esse booleano, `recadosNoCabecalho` (`podeVerRecados` **e** algum tipo efetivamente ligado e visível com a marca da instalação, que depende de D1), é calculado no **servidor**, no `app/app/layout.tsx`, com uma leitura de `platform_config` e **nenhuma busca**, e chega ao `TopBar` e ao `UserMenu` pela casca. Calculado no navegador depois do GET, o tema apareceria e sumiria a cada carga: o cabeçalho pularia. Para quem não passa em `podeVerRecados` a leitura nem acontece;
- mudar as chaves em Configurações faz `router.refresh()`, para o cabeçalho acompanhar (o ícone some com tudo desligado e o tema volta);
- o teste de `TopBar.celular.test.tsx:124-133` vira dois casos: sem recados, tudo como hoje; com recados, tema com `max-[411px]:hidden` e ícone com `max-[359px]:hidden`;
- os dois controles do grupo da direita que a conta do desenho visual não incluiu não ocupam largura no celular: o painel do módulo é `hidden md:inline-flex` (`components/modulo/PainelDoModulo.tsx:216`, `:228`) e o aviso de proposta é `fixed` (`components/shell/AvisoDePropostaEmDestaque.tsx:117`) [visto]. O corte de 412 px ainda precisa ser medido no cabeçalho real.

**Risco que sobra.** Quem troca só a cor continua contando como marca do produto. Forks herdam o canal (G).

---

### C9. Privacidade e o texto do README

**O que o GitHub vê a cada busca:**
- o IP do servidor;
- a data e a hora, que **são a hora em que alguém abriu o sistema**;
- o caminho pedido, que é igual para todos;
- os cabeçalhos medidos em C4. Junto com o caminho fixo, eles dizem "este IP roda este software, numa versão que já tem recados".

**O que ninguém vê:** o domínio do CRM, quem administra, empresas, usuários, conversas, contatos, a versão exata, e o que foi anunciado na faixa, visto, dispensado ou clicado. Essas marcas ficam no banco da VPS e não saem.

**No clique:** o navegador de quem administra vai ao destino sem `Referer` e com uma URL igual para todos.

**Frase atual do README** (`README.md:1039-1040`) [visto]: *"A única coisa que pode sair da sua máquina para nós é o relatório de erro descrito abaixo — e só se você deixar."* Ela continua verdadeira (nada vai **para a equipe**) e ganha o complemento abaixo.

**Texto novo do README**, em item próprio depois de "Telemetria (Sentry)":

> - **Canal de recados:** a equipe do projeto publica um arquivo de recados: avisos sobre o sistema (correções, falhas de segurança, versões novas) e, separadamente, oportunidades de parceiros, que são conteúdo comercial. Só quem administra o servidor vê; quem atende não vê. Para baixar o arquivo, seu sistema se conecta ao GitHub, onde o arquivo fica. O GitHub vê o endereço do seu servidor e a hora do pedido — que é a hora em que você abriu o sistema. A equipe que publica os recados não recebe nem isso. O pedido não leva nome, conversa, cliente nem a versão do seu sistema. A busca acontece no máximo uma vez a cada 6 horas, e só começa depois que o sistema mostrou, no topo da tela, o aviso de estreia do canal: no dia seguinte, ou antes se você pedir para ver. O arquivo é assinado digitalmente, e o sistema só mostra recados cuja assinatura confere com as chaves que vêm dentro dele. Os links de um recado só levam a endereços escritos no código do sistema; um endereço novo exige uma versão nova, visível no histórico. Para desligar: **Configurações › Recados** (tudo, ou só um dos tipos). Com tudo desligado, o sistema não busca mais nada. Quem administra o servidor também pode desligar pelo `.env` (`RECADOS_GERAL=desligado`), e aí a tela não consegue religar.

O README **não** diz "não tratamos dado nenhum", e **não** diz "se não veio da equipe, não aparece". A segunda frase é falsa no ramo em que o ambiente de assinatura é comprometido. Na prática, "da equipe" quer dizer "da chave".

**Frases curtas da tela:** *"Seu sistema só baixa um arquivo de recados. Por este canal, nenhuma conversa, cliente ou cadastro seu é enviado."* O "por este canal" é necessário: os agentes de IA e o WhatsApp enviam conversas por outros caminhos.

**LGPD** (não é parecer jurídico). O IP de uma VPS de pessoa física pode ser dado pessoal. Quem decidiu que a VPS fala com o GitHub para esta comunicação foi o projeto. A posição defensável é: **tratamento mínimo, finalidade declarada, aviso antes da primeira busca (C5) e recusa em um clique**. Não é a de "não tratamos". O formulário do parceiro é tratamento de quem o recebe, e o recado nomeia esse controlador (D8). Hospedar em domínio próprio com log (D2-C) passaria a pôr IPs nas mãos da equipe, com finalidade, retenção e aviso próprios.

**Risco que sobra.** Se um dia nascer o caminho `v2/`, o caminho pedido passa a revelar a faixa de versão. O teste da forma do pedido (C15) obriga a mudar a frase "nem a versão do seu sistema" no mesmo PR.

---

### C10. Contar instalações vivas

**Recomendação: não contar** (decisão D2).

| Opção | O que a equipe vê | Consequência |
|---|---|---|
| **A. Não contar** (recomendada) | nada | "a equipe não recebe nem isso" continua verdadeira |
| B. Contador agregado de downloads (asset de release no repositório `recados`) | um número total, sem IP | é telemetria e precisa ser declarada. Republicar o asset zera o contador. A busca teria de aceitar um redirect para o host de objetos do GitHub [suposto] |
| C. Domínio próprio com log | o IP de cada instalação | tratamento de dado pessoal pela equipe; a frase do README cai |

A reação a uma oportunidade se mede **no destino** (cliques e cadastros, com UTM fixa, igual para todos), depois de um clique voluntário.

---

### C11. Chegar a quem já instalou

**Decisão.** Tudo vem na imagem do `app`:
- não há schema novo, então o passo do baseline no `update.sh` não muda;
- não há cron;
- as variáveis novas são **opcionais, com padrão vazio**: `RECADOS_GERAL`, `RECADOS_AVISOS`, `RECADOS_OPORTUNIDADES` (vazio ou `ligado` deixam a decisão com a tela; qualquer outro valor desliga e trava, C6), `RECADOS_ORIGEM` e `RECADOS_CHAVE_PUBLICA`. Seguem o padrão de `lib/env.ts:124,686` (`z.string().optional().default("")`) [visto] e entram em `.env.example`.
- `RECADOS_ORIGEM` e `RECADOS_CHAVE_PUBLICA` servem ao e2e e a um fork com canal próprio. **A chave pública do `.env` substitui as embutidas, não soma**: o canal de um fork nunca se mistura com o nosso, e uma origem trocada sem a chave dela não mostra nada.
- **Rollback** (código antigo sobre banco novo): o código ignora as linhas `RECADOS_*` e não busca nada.
- Fragmento `.changes/<n>-canal-de-recados.md` com `impacto: capacidade_nova` e `secao: adicionado`. Versão minor.

**Risco que sobra.** Uma versão futura que **amplie** quem busca (por exemplo, mudando D1) é um "religa depois de atualizar". Ela precisa sair com fragmento `exige_acao` e texto explícito.

---

### C12. API para a tela

Todas as rotas exigem `podeVerRecados` (403 sem busca), usam `ok()`/`fail()` e `force-dynamic`. Há três réguas:

- **Leitura** (`GET`): sessão + `podeVerRecados` + a régua de sessão das telas (`mfaEmDivida`): quem tem a verificação em duas etapas passa com o código provado ou com o aparelho confiável; sessão só de senha recebe `403 mfa_required`.
- **Registro do que a tela mostrou** (`aviso_exibido`, `estreia_fechada` e `apresentacao_aberta` da estreia; os eventos da faixa; as marcas): a régua da leitura, mais `requireSupportWrite`. Aceita o aparelho confiável, sem pedir o código de novo: é contabilidade de exibição, e sem ela o canal não funcionaria para quem navega em aparelho confiável — a hora do aviso de estreia nunca seria gravada e a mesma faixa voltaria a cada carregamento. A tela tenta de novo a cada leitura do painel enquanto o registro não chega.
- **Escolha de quem administra** (`PATCH /preferencias` e o evento `pediu_para_ver`, que adianta a primeira busca): o registro, mais `requirePlatformAdminEscrita` — o padrão de `escritaDeAdminOuRecusa` (`app/actions/settings/updateModuloDaInstalacao.ts:57`) [visto]. Aqui o desafio de verificação em duas etapas é esperado, e a tela leva a ele.


| Rota | Faz | Audita |
|---|---|---|
| `GET /api/v1/system/recados` | aplica C5 e C6, pode buscar (C4), filtra, escolhe a faixa (C5a) e devolve | não (leitura). Os efeitos do sistema (`recados.recebidos`, `recados.recusados`) auditam só quando acontecem |
| `POST /api/v1/system/recados/estreia` `{ evento: "aviso_exibido" \| "estreia_fechada" \| "apresentacao_aberta" \| "pediu_para_ver" }` | grava uma vez (C5) | `recados.estreia` `{ evento }`, só na primeira gravação |
| `PATCH /api/v1/system/recados/preferencias` `{ geral?, avisos?, oportunidades?, origem: "configuracoes" \| "estreia" \| "recado" }` | sobrescreve só as chaves que o pedido nomeia; as outras ganham linha se ainda não tinham (C6), de modo que duas escolhas simultâneas não religam o que a outra desligou. Com `origem: "configuracoes"` e alguma chave passando de desligada para ligada no estado efetivo, grava também `RECADOS_PEDIU_PARA_VER_EM` (se ausente). Tentar ligar uma chave travada pelo `.env` responde `409 recados_travado_pelo_servidor` (código novo em `lib/api/errors.ts`) | `recados.preferencias_alteradas` `{ de, para, origem }` |
| `POST /api/v1/system/recados/faixa` `{ evento: "exibida" \| "encerrada", ids: string[] }` | C5a: marca `anunciado`, grava ou apaga `RECADOS_FAIXA_EM_EXIBICAO` e a hora da última faixa de oportunidade. Ids que não são os da faixa escolhida agora são ignorados | `recados.faixa` `{ evento, ids }`, só quando algo mudou |
| `PATCH /api/v1/system/recados/marcas` `{ marcas: { "<id>": "visto" \| "dispensado" } }` | grava em `RECADOS_MARCAS`, em lote: abrir a gaveta marca todos os listados como `visto` numa chamada só (o crítico só ao ser aberto) | `recados.marcado` `{ marcas }`, só quando algo mudou |

Resposta do GET:

```json
{
  "data": {
    "preferencias": {
      "geral": true, "avisos": true, "oportunidades": false,
      "travadas": { "geral": false, "avisos": false, "oportunidades": false }
    },
    "estreia": { "apresentacao_vista": true, "busca_liberada": true, "ja_buscou": true },
    "faixa": {
      "tipo": "contagem",
      "ids": ["versao-1-170-corrige-envio-de-midia", "hostgator-programa-de-criadores"],
      "avisos": 1, "oportunidades": 1,
      "desde": null
    },
    "estado": { "ultima_confirmacao": "2027-01-12T14:02:11Z", "ultima_tentativa": "2027-01-12T14:02:11Z", "situacao": "ok" },
    "marca_propria": false,
    "recados": [
      {
        "id": "...", "tipo": "aviso", "gravidade": "normal",
        "titulo": "...", "resumo": "...", "corpo": "...",
        "acao": { "rotulo": "...", "url": "https://github.com/...", "destino": "github.com" },
        "publicado_em": "...", "expira_em": "...",
        "visto": false
      }
    ]
  }
}
```

- `faixa` é `null` ou um objeto com `tipo` (`"seguranca"`, `"estreia"`, `"aviso"`, `"oportunidade"` ou `"contagem"`), os `ids` que ela anuncia (vazio na estreia), as contagens por tipo e `desde` (`null` enquanto ela não foi desenhada). A tela não escolhe faixa: só decide se a desenha agora (segurança sempre; as outras com o topo livre) e avisa `exibida`. O título da faixa vem do recado na lista.
- O ponto do ícone sai de `visto` e `tipo`: cheio se há aviso não visto, vazado se só há oportunidade não vista, de erro se há crítico não visto, ou se `situacao` é `recusado` e a gaveta ainda não foi aberta nesta sessão do navegador. Esse último é estado só da tela, guardado como o de `AvisoFechavel`: o próprio `recusado` vive na memória do servidor (C7) e não merece linha no banco.
- `marca_propria` é `true` numa instalação com marca própria, e também quando a marca não pôde ser lida (falha fechada). Com ele, a tela não fala de oportunidade nem oferece controle sobre ela.
- `estado.ultima_tentativa` é a hora do último pedido que saiu, com ou sem sucesso. Mora na memória do processo: é `null` antes da primeira busca, depois de um reinício e com tudo desligado. Por isso o estado "desligada" aparece sem a hora.

Os valores de `situacao` são `ok`, `nunca_buscou`, `ainda_nao_buscou_desde_que_religou`, `indisponivel`, `ilegivel`, `replay`, `atualize`, `recusado`, `sem_confirmacao` e `erro_interno`. Cada um tem uma frase na tela. `recusado` é o único que usa a moldura de segurança. Recado dispensado não é enviado. Nenhum desses estados ganha faixa: eles moram na gaveta e em Configurações.

---

### C13. Retirada e emergência

- **Retirar um recado:** publicar um arquivo novo sem ele (a lista vazia é válida). Ele some de toda instalação que buscar: até 5 minutos de CDN [medido: `max-age=300`] mais até 6 h de cache local, para quem abrir o sistema nesse período.
- **Retirar sem chave nenhuma:** apagar o arquivo do repositório, o que dá para fazer pelo site do GitHub, inclusive no celular. As instalações ficam com o último conteúdo confirmado até completar **72 h** sem confirmação. Depois disso, nada aparece, e a tela mostra `sem_confirmacao`.
- **`scripts/recados/conferir.ts`** (no repositório do produto) baixa o arquivo publicado e passa por ele o **leitor real**. Reporta itens descartados e destinos fora da lista. É o passo final de toda publicação, e qualquer pessoa pode rodá-lo.

#### Roteiro de uma página, para quem não programa

**No dia a dia**
1. O texto do recado é escrito (por você, ou preparado num PR do repositório de recados) e revisado.
2. No **computador de assinatura**, abra a pasta do canal e rode `node recados.mjs assinar fonte.json`.
3. Leia o que aparece na tela: o título, o texto e o destino de cada recado. **Se algo não for o que você escreveu, pare.**
4. Digite a senha. O programa grava o `publicado.json`. Envie para o repositório de recados.
5. Rode o conferidor ou peça que alguém rode. Ele precisa dizer "0 descartados".
6. **O público:** quem administra uma instalação vê o recado na próxima vez que abrir o sistema, em até cerca de 6 horas.

**Estou viajando**
- Não precisa fazer nada. Todo recado vence sozinho, em no máximo 90 dias.
- Para tirar um recado do ar com urgência, sem o computador de assinatura: apague o arquivo pelo site do GitHub.
- **O público:** o recado continua por até 3 dias. Depois, a tela diz que não foi possível confirmar os recados e não mostra nada.

**A chave de uso vazou** (ou o computador de assinatura foi comprometido)
1. Pegue a chave reserva, guardada fora do computador de assinatura.
2. No computador de assinatura (limpo ou reinstalado), assine com a **reserva** um arquivo que traga o conteúdo atual e `"chaves_revogadas": ["R1"]`. Publique.
3. A próxima versão do produto traz uma chave de uso nova.
- **O público:** nada muda na tela de quem buscar o arquivo novo. Um arquivo assinado com a chave vazada passa a aparecer como "Um arquivo de recados foi recusado".

**Perdi tudo** (senha e reserva)
1. Apague o arquivo pelo site do GitHub. **Se não apagar, o último arquivo continua válido e os recados ficam até a validade de cada um.**
2. A próxima versão do produto traz chaves novas, e um arquivo novo é publicado com elas.
- **O público:** em até 3 dias depois de apagar, nada aparece. Quem atualizar volta a receber. Quem não atualizar vê "Atualize o sistema para voltar a receber recados".

---

### C14. Assinatura e custódia

**Decisão.**
1. **O assinador é um arquivo único** (`recados.mjs`, com os subcomandos `gerar-chave`, `conferir`, `assinar` e `verificar`), feito só com módulos `node:` e sem `node_modules`. Ele **não é executado a partir do repositório do produto**. A cópia em uso mora no ambiente de assinatura, com o sha256 anotado na cerimônia. Trocar a cópia exige revisão humana e anotar o hash de novo.
2. **O ambiente de assinatura não executa nenhum programa que uma conta onde rode automação (agentes de IA, esteiras de CI, scripts de terceiros) consiga alterar.** Isso inclui o runtime do Node. Recomendação (D4): **outro computador**, onde automação nunca roda, com o Node instalado ali. A alternativa mais fraca, e declarada como tal, é um segundo usuário do sistema com o seu próprio Node. Ela protege contra descuido, e não contra automação comprometida com poder de administrador.
3. **O assinador mostra, antes de pedir a senha**, em texto legível: tipo, título, corpo, `publicado_em`, `expira_em` e o **destino como está escrito** (host e caminho) de cada recado, mais as revogações. A senha só é pedida depois de uma confirmação explícita.
4. O assinador põe `emitido_em = agora` e confere só a estrutura: JSON válido, `expira_em` presente e dentro de 90 dias, ids únicos. **Quem decide o que aparece é o leitor do produto.** Uma regra que o assinador não conheça falha para o lado seguro: o item é descartado, e o conferidor (C13) acusa.
5. A credencial que dá push no repositório de recados, a partir do ambiente de assinatura, só escreve nesse repositório.
6. As chaves privadas (PKCS#8 cifrado com senha) nunca ficam em repositório, em segredo de CI, no `.env` ou em máquina onde rode automação. A **reserva** fica fora do computador de assinatura.

**O que quem só tem push consegue fazer:** apagar o arquivo (o que leva a `sem_confirmacao` em 72 h) ou reenviar um arquivo mais antigo (o que leva a `replay` e, depois, ao mesmo efeito). Não consegue publicar conteúdo novo.

**Alternativa descartada.** Assinar a partir de `scripts/` no repositório do produto: é código que recebe PR de terceiros e alteração de automação, e ele leria a chave já decifrada.

**Risco que sobra.** O ambiente de assinatura comprometido publica. O dano fica limitado pela lista fechada, pelos limites, pela validade e pela regra das 72 h.

---

### C15. Testes e cercas

| Promessa | Teste | Tipo |
|---|---|---|
| Os dois tipos (ou a chave geral) desligados → **zero** `fetch` | `lib/recados/busca.test.ts`: espião em `globalThis.fetch`. Geral desligada → 0; avisos e oportunidades desligados → 0; **leitura das chaves em erro** → 0; `.env` `desligado`, `off`, `FALSE`, `0` ou um valor digitado errado, com banco `ligado` → 0; **a primeira busca que não pôde ser registrada** → 0 | unit |
| **Zero busca antes da estreia** | mesmo arquivo: sem `RECADOS_AVISO_EXIBIDO_EM` → 0; exibido há 23 h, sem (a) → 0; exibido há 24 h → 1; com `RECADOS_PEDIU_PARA_VER_EM` → 1; `estreia_fechada` e `apresentacao_aberta` não gravam `RECADOS_PEDIU_PARA_VER_EM` → 0 | unit |
| **Só ligar uma chave em Configurações é pedido** | `lib/recados/preferencias.test.ts`, sobre a função que a rota de preferências usa: `origem: "configuracoes"` com uma chave passando de desligada para ligada → grava `RECADOS_PEDIU_PARA_VER_EM`; `"configuracoes"` desligando uma e deixando a outra ligada → não grava; "Desligar tudo" → não grava; `origem: "estreia"` com "Manter só os avisos" ou "Desfazer", que religam → não grava; `origem: "recado"` → não grava | unit |
| **A faixa de estreia só conta quando aparece** | `components/recados/FaixaDeRecado.test.tsx`: a de estreia **empilha** (C5): com outra faixa na pilha ela é desenhada mesmo assim, e o `aviso_exibido` sai uma vez, quando ela é desenhada. (Esta linha dizia que ela esperava o topo livre; o desenho e o código dizem que empilha.) | unit (RTL) |
| Só oportunidades desligadas → 1 busca, nenhuma oportunidade na saída | `lib/recados/busca.test.ts` | unit |
| **Tipo novo não nasce ligado** | `lib/recados/preferencias.test.ts`: um tipo fictício acrescentado à tabela de tipos, sem linha própria. Com a geral desligada → desligado; com oportunidades desligadas → desligado | unit |
| **Nenhuma sequência de cliques religa oportunidades por omissão** | mesmo arquivo: gera sequências de ações (Desligar, Manter só avisos, ligar avisos, Desfazer, Não receber oportunidades) que nunca **ligam** oportunidades explicitamente. Depois de qualquer "Desligar", oportunidades ficam desligadas | unit (propriedade) |
| `.env` `ligado` não religa | mesmo arquivo | unit |
| Regra de aceitação | `lib/recados/assinatura.test.ts`, com chaves geradas no teste, um caso por passo de C2: 1 byte trocado; chave desconhecida → `atualize`; inválida → `recusado`; revogada → `recusado`; revogação sem reserva ignorada; reserva não se revoga; reserva revoga chave que já saiu da imagem mas deixou marca; `emitido_em` > agora + 24 h; **mesmo arquivo rebuscado passa (≥)**; arquivo mais antigo → `replay`, **seja de quem for a assinatura**; marca de chave revogada sai da conta; arquivo barrado não revoga nada; lista vazia assinada passa | unit |
| **O piso vale na ordem em que os arquivos chegam** | mesmo arquivo, com uma instalação simulada que recebe os arquivos em sequência: reserva e depois chave de uso (o da reserva não volta); arquivo de transição das duas chaves de uso; último arquivo de uma chave que parou de assinar; **emergência** (a reserva revoga na hora a chave que adiantou a data, e o canal segue com arquivos de agora); o arquivo de emergência servido de novo depois de substituído; reserva antiga que não revoga quem segura o piso. E **todas as ordens de 4 arquivos** de um conjunto de 7, conferidas contra a regra escrita em termos de arquivos: nada passa por cima de um aceito mais novo que ainda tenha chave valendo, só a reserva revoga, nada é barrado sem motivo, e rebuscar não muda nada | unit |
| **O piso mora no banco e não regride** | `lib/recados/busca.test.ts`: arquivo mais velho → `replay`, sem renovar a confirmação das 72 h; o piso depois de um reinício do processo; marca que não pôde ser gravada → o arquivo não vale; **dois processos** (o outro gravou no meio → verifica de novo, não regride, nem com o mesmo arquivo rebuscado; soma em vez de sobrescrever; disputa sem fim → `erro_interno`); estado no formato anterior continua valendo. As 72 h sem confirmação → nada mostrado estão no mesmo arquivo. `lib/recados/estado.test.ts` passa pela consulta de verdade de `lib/instalacao/config.ts`, sobre uma tabela em memória que aplica os filtros: a gravação só passa sobre o valor que foi lido. A atomicidade no Postgres não é exercitada por teste | unit |
| **O pedido não leva cabeçalho da telemetria** | `tests/unit/recados-pedido-sem-rastreio.test.ts`: servidor `node:http` de verdade, Sentry inicializado por `sentry.server.config.ts` com DSN falso; o controle (um `fetch` comum **chega** com `sentry-trace` e `baggage`) e a busca pelo caminho real, que chega só com `accept` e os cabeçalhos do próprio `fetch` | unit |
| **Id de recado é só um nome** | `lib/recados/faixa.test.ts` e `lib/recados/busca.test.ts`: recado com id `constructor` ganha a faixa de segurança, é marcado em lote e lido de volta | unit |
| Conteúdo nunca vira HTML | `components/recados/GavetaDeRecados.test.tsx` (e `lib/recados/conteudo.test.ts`, do lado do leitor): corpo com `<script>`/`<img onerror>` aparece literal; URL no corpo não vira `<a>` | unit (RTL) |
| **Lista fechada por endereço** | `lib/recados/destinos.test.ts`: crítico com URL externa → descartado; aviso para a raiz do repositório, uma issue ou `github.com/outro/...` → descartado; oportunidade para `docs.google.com/forms/...`, um host com sufixo enganoso, homógrafo, `%2e`, porta, usuário, fragmento ou query não-UTM → descartada; URL diferente da forma normalizada → descartada | unit |
| Limites do leitor | `lib/recados/conteudo.test.ts`: 4 oportunidades → 3 mais recentes; 11 avisos → 10; `expira_em` ausente ou > 90 dias → descartado; campo `video` → descartado; tipo desconhecido → descartado sem derrubar os outros | unit |
| **Escolha da faixa** | `lib/recados/faixa.test.ts` (função pura, relógio injetado): crítico não aberto → só segurança, mesmo com estreia e avisos novos, e mesmo depois de `encerrada`; estreia antes de aviso; um aviso e uma oportunidade novos → `contagem` com 1 e 1; recado `anunciado` ou `visto` → sem faixa; faixa em exibição volta igual até `desde + 24 h` e some depois, com os recados ainda não vistos | unit |
| **Faixa de oportunidade respeita 7 dias** | mesmo arquivo: oportunidade nova 6 dias e 23 h depois de `RECADOS_ULTIMA_FAIXA_OPORTUNIDADE_EM` → fora da faixa (aviso novo junto ganha faixa sozinho); 7 dias depois → entra; `exibida` com um id de oportunidade grava a hora; `exibida` com ids que não são os escolhidos → nada muda; `publicado_em` antigo não fura a janela | unit |
| **Faixa espera o topo livre, menos a de segurança e a de estreia** | `components/recados/FaixaDeRecado.test.tsx`: com um irmão na pilha, aviso, oportunidade e contagem não são desenhados e `exibida` não sai; a de segurança e a de estreia são desenhadas e empilham; o irmão sai → a comum aparece | unit (RTL) |
| **Faixa inativa não ocupa a pilha** | **Não construído.** O `tests/unit/faixas-do-topo-inativas.test.tsx` planejado aqui não existe. O que existe cobre só a faixa de recado: `components/recados/FaixaDeRecado.test.tsx` ("sem faixa escolhida, o invólucro fica vazio na pilha"). As outras faixas de `FaixasDeCima` **não têm cerca**: uma faixa futura que renderize um invólucro vazio calaria os recados comuns (aviso e oportunidade) sem nenhum teste reprovar | — |
| **Forma do pedido** | `tests/unit/recados-forma-do-pedido.test.ts`: cita **literalmente** a frase do README ("O pedido não leva nome, conversa, cliente nem a versão do seu sistema") e reprova se ela sumir do README; confere, no pedido que sai de verdade pelo `fetch` (e no de `pedidoDosRecados()`), que sem `RECADOS_ORIGEM` a URL é a constante exata, sem query, sem corpo, só com o cabeçalho `accept`, com `redirect: "error"` e sem a versão do produto. Mudar qualquer um reprova e obriga a revisar a frase. `lib/recados/busca.test.ts` repete a forma pelo painel | unit |
| **Filtro local só por atributo que não identifica a instalação** | `lib/recados/cercas.test.ts`: varre o código de `lib/recados/exibicao.ts` e reprova se ele citar organização, domínio, usuário, `settings` ou o `.env`. É uma lista de termos proibidos, não a lista fechada de atributos permitidos que este desenho pedia | unit |
| Quem vê | `app/api/v1/system/recados/route.test.ts`: agente, admin de organização, `support_readonly`, sessão de suporte e o canal dormente → 403 nas cinco rotas, sem chamar o painel nem as ações (logo, sem busca). O zero `fetch` com o canal dormente e a marca ilegível → nenhuma oportunidade estão em `lib/recados/busca.test.ts` | unit |
| **Faixa e ícone não aparecem para quem não pode ver** | `components/recados/canal-dormente.test.ts` (a faixa e o ícone só são montados atrás da resposta do servidor), `components/shell/TopBar.celular.test.tsx` (sem recados: nenhum ícone, nenhuma gaveta, nenhum pedido) e `components/recados/GavetaDeRecados.test.tsx` (com tudo desligado, o ícone sai) | unit (RTL) |
| Cabeçalho do celular | `components/shell/TopBar.celular.test.tsx:124-133` em dois casos: sem recados, tema com `max-[359px]:hidden` (como hoje); com recados, tema com `max-[411px]:hidden` e ícone com `max-[359px]:hidden` | unit |
| Nada é acrescentado à URL | `components/recados/GavetaDeRecados.test.tsx`: `href` é idêntico ao recebido; `rel` é `noopener noreferrer` | unit |
| Cercas estáticas | `lib/recados/cercas.test.ts`: o único `fetch` está em `busca.ts`; nenhum `dangerouslySetInnerHTML` em `lib/recados/` (em `components/recados/` **não há cerca estática**: vale o teste de comportamento da gaveta). A categoria `DESTINO_DE_RECADO` **não foi criada**: `github.com` entrou em `HOSTS_DECLARADOS` de `tests/unit/branding.test.ts` como `PLATAFORMA`, e nenhum teste compara essa lista com `lib/recados/destinos.ts` | unit |
| Ponta a ponta | **Não construído.** `tests/e2e/recados.spec.ts`: receptor HTTP local que **conta acessos**, com `RECADOS_ORIGEM` e `RECADOS_CHAVE_PUBLICA` de teste. Com a faixa de estreia no topo: 0 acessos. "Ver os recados": 1. O recado chega com a sua faixa; recarregar não a repete depois de "Fechar". O dono vê, abre e clica. O agente não vê faixa nem ícone. "Desligar" seguido de recarregar: 0 acessos novos e a frase "não busca mais nada" | e2e |

Não há teste novo de invariante de banco, porque não há schema novo.

---

### C16. Sistema Vivo e modelo de ameaças

**Living System Checklist: canal de recados**
- **Quem me alimenta?** `melgarafael/recados/v1/publicado.json`, por `lib/recados/busca.ts`; as escolhas e o estado em `platform_config` (`RECADOS_*`).
- **Quem eu alimento?** A faixa de recado na pilha do topo (`FaixasDeCima`), o ícone de recados no cabeçalho (`TopBar`), o cartão no hub de Configurações, a gaveta e a página de recados, os links de destino e o `api_audit_log`.
- **Que atividade/log eu emito?** `recados.estreia`, `recados.preferencias_alteradas`, `recados.faixa`, `recados.marcado`, `recados.recebidos` (quando há conteúdo novo) e `recados.recusados` (na transição). `logger` em toda falha de busca, com a `situacao`.
- **Onde eu apareço na tela?** A faixa no topo (uma vez por recado), o ponto no ícone do cabeçalho, a gaveta e a página `/app/settings/recados`, com as chaves, a última confirmação, a `situacao` em linguagem humana e as chaves travadas pelo `.env`.
- **Por qual porta se chega até mim?** O ícone do cabeçalho (de 360 px para cima), as faixas do topo e o cartão no hub, para quem passa em `podeVerRecados`, mais a allowlist justificada em `navegacao-completude` (C8).
- **Qual meu mecanismo anti-morte?** `expira_em` obrigatório (≤ 90 dias), a regra das 72 h e o aviso crítico, que sempre leva à tela de Atualização.
- **Onde se configura o que eu uso?** `/app/settings/recados`, para ver e mudar. O piso fica no `.env`. Sem escolha, o padrão é ligado depois da estreia, e a tela diz isso.
- **Qual a continuidade IA↔humano?** Não se aplica: nenhum agente lê ou escreve recado.
- **Qual meu laço de retorno?** Arquivo recusado vira estado na tela e entrada de auditoria. Item descartado aparece no conferidor (C13). Recado errado se retira (C13). **Por desenho, nada volta da instalação para a equipe**: a qualidade de uma oportunidade se mede no destino.
- **Atualizei o mapa vivo?** `docs/architecture/canal-de-recados.architecture.json`, com arestas para `platform_config`, `api_audit_log`, `atualizacao-self-service` (`docs/architecture/atualizacao-self-service.architecture.json`, que existe) e a marca da instalação.

**Item novo de `docs/threat-model.md`**, depois do T8 (`docs/threat-model.md:231`) [visto]:

> ### T9 — Recado remoto exibido a todas as instalações 🟠 INFERIDO (impacto), MITIGADO por desenho
>
> O canal de recados (`lib/recados/`) mostra a quem administra cada instalação o conteúdo de um arquivo público (`raw.githubusercontent.com/melgarafael/recados`). **A raiz de confiança é o ambiente de assinatura e o histórico do produto.** Push no repositório de recados sozinho não publica nada: o arquivo precisa de assinatura Ed25519 de uma chave embutida na imagem (`lib/recados/chaves.ts`). O que um recado consegue fazer é limitado por regras compiladas no produto: links só para a lista fechada de endereços (`lib/recados/destinos.ts`), aviso crítico só para tela interna, validade obrigatória de no máximo 90 dias, no máximo 3 oportunidades e 10 avisos, texto puro. Mudar essas regras exige uma versão nova do produto, publicada pela mesma conta e pela mesma esteira (`.github/workflows/publish-image.yml:21-24`) que já publicam a imagem. Por isso o canal não cria uma raiz nova: ele acrescenta a **urgência** de um conteúdo que chega sem ninguém atualizar. As defesas: revogação só pela chave reserva, piso anti-replay (arquivo mais velho que o último aceito não vale, seja de quem for a assinatura), nada mostrado depois de 72 h sem confirmação, e nada buscado antes da estreia nem com a chave geral desligada.
>
> **Ressalva:** quem compromete o ambiente de assinatura publica um recado válido em até 6 h, com texto à escolha e com link apenas para os destinos já permitidos. A cerimônia de chaves e o isolamento desse ambiente não estão no CI. A verificação com a chave **real** só é exercitada pelo `scripts/recados/conferir.ts`. A lista fechada não foi testada contra redirecionador aberto no host do parceiro.

---

### C17. Fatias de entrega

**Fatia 1: a estreia.** Tudo o que precisa estar na **primeira** imagem, porque quem não atualiza fica com ela para sempre:
- **o verificador inteiro** (C2): várias assinaturas, papéis de chave, revogação só pela reserva, piso único sobre a marca de cada chave (com `max`, e sem a marca da chave revogada), janela de 24 h, os estados `atualize` e `recusado`, a regra das 72 h;
- **a lista fechada de destinos** e as regras de forma de URL (C3), incluindo a ação interna para Atualização (o crítico só aceita esse destino);
- **os limites do leitor**: 3 oportunidades, 10 avisos, validade de no máximo 90 dias e obrigatória, recado sem vídeo, tipo desconhecido descartado;
- **a regra da estreia** (C5), com a faixa de estreia e a apresentação dentro do produto;
- **as faixas do topo** (C5a): a escolha no servidor, uma por vez, a espera pelo topo livre, a de segurança e a de estreia empilhando, a faixa de oportunidade 1 vez a cada 7 dias, e as marcas `anunciado`/`visto`/`dispensado`. Vão na primeira imagem porque "uma vez por recado" e "1 vez a cada 7 dias" são regra do leitor, e um leitor que não as tenha mostraria faixa a cada recado para sempre;
- **a chave geral** e as três linhas gravadas em toda escolha, com o `.env` só para desligar, e o pedido para ver só pela origem `configuracoes` (C6);
- `podeVerRecados`, o leitor de marca com erro, o ícone do cabeçalho com o corte de largura do celular (C8), as cinco rotas, a página e a gaveta (do desenho visual), o README, a linha do `install.sh`, o T9, o mapa vivo, `.changes/`, os testes de C15 e o e2e;
- fora do código: o assinador e o conferidor, e as ações do mantenedor (criar o repositório `recados` e fazer a cerimônia de chaves no ambiente de assinatura).

**O que a fatia 1 prova sozinha:** nada sai antes da estreia; desligar zera os acessos (o receptor do e2e conta); um arquivo forjado é recusado; um aviso não consegue apontar para fora da lista; cada recado ganha faixa uma vez, e nenhuma faixa de recado comum cobre uma faixa de operação.

**Fatia 2: avisos que se resolvem sozinhos.** `ate_versao` (o aviso some quando a versão instalada alcança). Versão é um atributo que não identifica a instalação. Uma instalação da fatia 1 ignora o campo e mostra o aviso, o que é seguro (C3, regra de evolução): só exibe a mais, e só para quem está numa versão anterior à fatia 2.

**Fatia 3: depois de medir a reação ao primeiro convite.** Um tipo comercial novo (marcas de terceiros), com chave própria que herda Oportunidades e exige a geral. Instalações antigas o descartam por construção.

**Histórico, em uma linha:** o recado já foi desenhado como balão no canto do menu com sinal na linha da versão, e virou faixa no topo com ícone no cabeçalho porque aquilo era discreto demais e não existia no celular (`arquitetura-visual.md`, seção 11).

---

## D. Contrato final de um recado (v1)

| Campo | Obrigatório | Observação |
|---|---|---|
| `id` | sim | `^[a-z0-9-]{3,64}$` |
| `tipo` | sim | `aviso` \| `oportunidade` |
| `gravidade` | só em `aviso` | `normal` \| `critico` |
| `titulo`, `resumo`, `corpo` | sim | texto puro, com os limites de C3 |
| `acao` | não | `{ rotulo, url }`, com `url` da lista fechada do tipo |
| `publicado_em` | sim | no futuro significa agendado |
| `expira_em` | **sim** | no máximo 90 dias depois de `publicado_em` |
| `ate_versao` | não (fatia 2) | só em `aviso` |

Não existem `video`, `parceiro` nem filtro por idioma: o arquivo é só em pt-BR, e o idioma pode entrar depois, porque não identifica a instalação.
O servidor acrescenta `acao.destino` e `visto` a cada recado, e devolve a `faixa` ao lado da lista (C12).
O arquivo tem `formato`, `emitido_em`, `chaves_revogadas` e `recados`.

---

## E. Decisões que são do mantenedor

| # | Decisão | Recomendação | O que muda em cada resposta |
|---|---|---|---|
| D1 | Com marca própria: não aparece nada, **ou** só avisos (sem conteúdo comercial e sem a nossa marca na moldura) | **Só avisos.** Com a lista fechada, um aviso não consegue carregar propaganda, e esconder tudo deixa o revendedor (normalmente o administrador da instalação) sem aviso de falha grave | "Nada": com marca própria (ou marca ilegível), não há busca. "Só avisos": a busca sai se a chave de avisos estiver ligada |
| D2 | Contar instalações vivas | **Não contar** | Contar (C10-B/C) muda o README e a análise de LGPD |
| D3 | Onde hospedar | Repositório público separado, de nome neutro | Ramo no repositório do produto põe a marca na URL e desce em todo clone |
| D4 | Onde fica a chave que assina | **Outro computador**, onde automação nunca roda. Alternativa mais fraca, declarada como tal: segundo usuário com o seu próprio Node | Com o segundo usuário, o T9 precisa dizer que o isolamento não resiste a automação com poder de administrador |
| D5 | Vídeo da apresentação dentro do sistema ou em outra aba | **Outra aba** | Dentro do sistema: acrescentar `youtube-nocookie.com` à política de quadros, e o terceiro vê o IP só depois do clique |
| D6 | Frequência da busca | **6 horas** | 24 h: retirada mais lenta. 1 h: mais requisições |
| D7 | Ligado por padrão × pedir para ligar na estreia | **Manter ligado por padrão, com a regra da estreia (C5).** Pedir para ligar é mais limpo perante quem lê o código e contradiz menos o próprio kit, mas derruba o alcance | Pedir para ligar: a condição (b) de C5 deixa de existir |
| D8 | Fatos do primeiro recado | Comissão, prazo, critério dos eventos, **quem recebe os dados do cadastro** e o endereço do formulário, que **tem de morar no domínio do parceiro ou numa página do projeto**, nunca num hospedeiro genérico de formulário | Sem esses fatos, o recado não é publicado |

---

## F. Requisitos para o desenho visual

O desenho visual (`prototipo.html`) é a referência de forma. A parte técnica exige que existam:
- uma frase para cada `situacao` de C12. `recusado` é o único estado com tratamento de segurança;
- `atualize` e `sem_confirmacao` têm frase própria, diferente de "Nenhum recado por enquanto";
- a chave travada mostra o motivo e onde se desfaz;
- o destino aparece ao lado de todo botão de ação;
- o X da faixa de estreia é "Fechar" e só fecha; nenhum botão da faixa de estreia libera a busca, nem "Manter só os avisos sobre o sistema", nem "Desfazer";
- a apresentação tem "Ver os recados" (libera a busca) separado de "Ver como funciona" (não libera);
- a confirmação de "Desligar" usa `ja_buscou` para escolher a frase;
- a tela **nunca escolhe** qual faixa mostrar: desenha a `faixa` que o GET devolveu, ou espera o topo livre, e avisa `exibida` só quando ela aparece de fato;
- o X de uma faixa comum e o "Ver" avisam `encerrada`; o X da faixa de segurança não avisa nada (fecha só na sessão);
- abrir a gaveta marca como `visto`, numa chamada só, todos os recados listados, menos o crítico, que só é marcado ao ser aberto;
- toda escolha de chave feita em Configurações › Recados manda `origem: "configuracoes"`; as da faixa de estreia mandam `"estreia"`, e as de dentro de um recado, `"recado"`;
- **requisito:** a faixa de **estreia** empilha como a de segurança, em vez de esperar o topo livre. Ela é a porta de tudo, inclusive dos avisos de segurança, e as faixas de conexão caída e de cobrança urgente não têm X (C5, risco que sobra). Ela tem tom de novidade, aparece uma vez por instalação e sai em 24 h, então o custo de empilhar uma vez é pequeno.;
- **a confirmar:** uma oportunidade que ficou sem faixa por causa da janela de 7 dias, e que a pessoa ainda não viu na gaveta, ganha a sua faixa quando a janela abre (C5a). O texto do desenho ("a segunda da semana entra na lista só com o ponto vazado") não diz o que acontece na semana seguinte; este documento escolhe "ganha, se ainda não foi vista", que continua respeitando 1 faixa a cada 7 dias.

---

## G. Limites conhecidos e aceitos

- **Forks** (1.771 em 21/12/2026). Herdam o canal e as chaves e mostram os nossos recados. Por isso o texto do recado diz "quem publica este recado" e não "a equipe que mantém este sistema". O cabeçalho "Da equipe que mantém este sistema", num fork que renomeou o produto, aponta para a equipe errada. O fork pode trocar a origem e a chave (`RECADOS_ORIGEM` e `RECADOS_CHAVE_PUBLICA`) ou remover o canal.
- **O histórico do repositório de recados pode ser reescrito** por quem administra a conta. O que não se reescreve na prática é a lista de destinos permitidos, que mora no histórico do produto, replicado em cada clone do kit e em cada fork.
- **Quem troca só a cor conta como marca do produto** (`lib/branding.ts:106-108`) e, portanto, vê oportunidades.
- **Bloquear a rede da VPS (ou o arquivo) por 72 h apaga também um aviso crítico.** O aviso de versão nova, que é outra peça (a linha da versão no menu), continua de pé. O sumiço aparece como estado próprio.
- **Um backup antigo restaurado** traz de volta a escolha e as revogações daquele dia. Uma instalação nova de versão antiga aceita uma chave já revogada até buscar o arquivo com a revogação. Isso fica limitado pela lista fechada e pela validade.
- **Topo sempre ocupado.** Uma instalação com uma faixa de operação permanente (canal de WhatsApp caído e abandonado, cobrança urgente) vê a estreia e o aviso de segurança, que empilham, mas não vê a faixa de aviso comum nem a de oportunidade enquanto o topo não ficar livre. Esses recados continuam na gaveta, com o ponto no ícone do cabeçalho.
- **Abaixo de 360 px não há ícone no cabeçalho.** A porta ali é o cartão em Configurações; as faixas aparecem normalmente.
- **Texto comercial sem link publicado como aviso** não é detectável por leitor nenhum.
- **As regras do leitor existem em dois lugares**: no produto (a autoridade) e, de forma estrutural, no assinador. Uma divergência só descarta itens, e o conferidor acusa.
- **Dois administradores `full`** dividem o estado de visto/dispensado. Raro, porque platform admin só nasce por bootstrap ou SQL.

---

## H. O que NÃO foi verificado

- O limite de taxa do `raw.githubusercontent.com` para pedidos sem autenticação, e se o dono do repositório enxerga algum log de acesso ao `raw`.
- Se o host do parceiro tem redirecionador aberto. O endereço do programa ainda não existe.
- `crypto.verify` com Ed25519 **dentro** da imagem. Foi medido no Node 22 do lado de fora, com a mesma versão principal.
- Se um administrador consegue reescrever o histórico do futuro repositório `recados` com proteção de ramo ligada. O repositório não existe.
- O formato de `docs/architecture/*.architecture.json`: vi que os arquivos existem, mas não li o esquema.
- O caminho do kit até `releases/latest` (`_common.sh:4317,4337-4340`) foi visto pelo mapa de bastidores e não relido nesta revisão.
- Como o hub de Configurações monta os seus cartões, isto é, se um cartão fora do catálogo de navegação cabe ali sem mudar o hub. Vi que o catálogo não modela o dono do servidor (`lib/navigation/catalogo.ts:1518-1527`), mas não li o componente do hub.
- Se alguma tela de altura fixa, além das que leem `--faixas-de-cima` (`components/shell/FaixasDeCima.tsx:17-19`), ignora a altura da pilha. A faixa de estreia no celular tem 157 px.
- O corte de 412 px do cabeçalho do celular: é conta sobre a medida registrada no código, não medida no cabeçalho real.
- A análise de LGPD não é parecer jurídico.
