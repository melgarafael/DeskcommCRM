# Submissões a diretórios

Diretórios de software open source são a alavanca de **GEO** mais subestimada do plano: a pesquisa mediu que **85,7% das citações que um LLM faz sobre uma marca apontam para domínios que ela não controla**, e esses diretórios estão entre os mais citados quando alguém pergunta "qual a melhor alternativa open source a X".

Não espere tráfego direto — não existe estudo público que quantifique visitas vindas de awesome-lists. O retorno é ser citável por terceiros.

---

## 1. awesome-selfhosted 🟢 elegível desde 27/11/2026 (quem abre é o Rafael)

> **Atualização de 30/11/2026:** a janela abriu em 27/11. O aviso "não submeta ainda" abaixo vale como histórico. Atenção à regra nova: o `CONTRIBUTING.md` do `awesome-selfhosted-data` (num comentário HTML no topo, que não aparece na página renderizada) proíbe que agente abra ou comente PR, escreva o YAML da entrada ou o texto do PR, sob pena de ban. Se a entrada pronta citada abaixo foi escrita com IA, ela não pode ser copiada: o Rafael escreve a dele, usando o template deles, e o arquivo daqui serve só como lista de fatos a conferir.

**341,9 mil estrelas** (API do GitHub, 30/11/2026; eram 308,6 mil em julho). É o diretório de maior peso da categoria.

⚠️ **Não submeta ainda.** O template de PR exige literalmente:

> *"Any software project you are adding was first released more than 4 months ago."*

O repositório foi criado em **28/04/2026**. A v1.0.0 saiu em **27/07/2026**.

**Vale 27/11/2026, não 28/08.** A regra diz *released*, não *criado*, e é o release que o revisor consegue conferir sem sair da página: a aba Releases mostra uma única entrada, e em agosto ela ainda dirá "1 month ago". Reprovação ali não é privada — fica na thread do PR, indexada, no domínio de 308 mil estrelas, lida exatamente pelo público que queremos. Esperar quatro meses custa menos do que isso.

Não há como acelerar honestamente: o "primeiro release" é uma data fixa no passado. Cortar releases novas agora não move o primeiro.

**A vaga compensa a espera.** A tag `Customer Relationship Management (CRM)` tem hoje **dois** projetos — `django-crm` e `espocrm` —, e **nenhum** com WhatsApp (conferido em 28/07/2026). Não é uma prateleira lotada onde viraríamos mais um item.

**Como funciona:** a submissão **não** vai no README. Vai como um arquivo YAML em [`awesome-selfhosted-data`](https://github.com/awesome-selfhosted/awesome-selfhosted-data), em `software/deskcommcrm.yml`, um item por PR, nome de arquivo em kebab-case.

**Entrada pronta:** `docs/growth/awesome-selfhosted-deskcommcrm.yml`. É só copiar o conteúdo abaixo dos comentários. Os nomes de tag e plataforma foram conferidos em 28/07/2026 contra o campo `name:` de cada arquivo do repositório deles — **não** contra o nome do arquivo, que é diferente (`customer-relationship-management-crm.yml` declara `Customer Relationship Management (CRM)`). Referenciar pelo nome do arquivo é a rejeição mais comum.

Dois campos que o arquivo **não** leva: `stargazers_count` e `commit_history` são injetados por um bot deles depois do merge.

> `depends_3rdparty: true` está correto e é deliberado: o agente depende de um provedor de LLM externo. Declarar isso é exigência do diretório e, no nosso caso, é também coerente com a postura do projeto — omitir seria o tipo de meia-verdade que a doutrina do repo não admite.

**Checklist do PR deles** (todos precisam ser verdade no dia): um item por PR · projeto ativamente mantido · instruções de instalação funcionando · sem duplicata em issues/PRs abertos ou fechados · campos opcionais e comentários removidos.

---

## 2. opensourcealternative.to 🟡 decisão de custo

**Formulário web.** Campos: e-mail, site da alternativa, nome, repositório, site do software proprietário, nome do proprietário.

Critérios: ser open source · ser alternativa a um software proprietário · ativamente mantido · self-hosted. **Cumprimos os quatro.**

**A decisão é de custo:**

| | |
|---|---|
| **US$ 29** | revisão em 48 horas |
| **Grátis** | fila de 6+ meses |

**Recomendo pagar.** Seis meses de fila é longo demais para uma campanha, e este é um dos domínios que aparecem na primeira página quando se busca "best open source CRM" — ou seja, é material de citação para LLM, que é exatamente o que estamos comprando. US$ 29 é o item mais barato do plano inteiro.

**Como preencher** — submeter uma vez por concorrente, começando pelo de maior volume de busca:

| Software proprietário | Site |
|---|---|
| Kommo | kommo.com |
| Intercom | intercom.com |
| Octadesk | octadesk.com |

Nome da alternativa: `DeskcommCRM` · Repositório: `https://github.com/melgarafael/DeskcommCRM`

---

## 3. AlternativeTo 🟢 trava do inglês resolvida na v1.139.0 (07/12); quem envia é o Rafael

> **Atualização de 16/11/2026:** a FAQ da AlternativeTo exige que o app "support the English language". A interface em inglês foi promovida às telas principais; frases sem cobertura ainda caem em português.
>
> **Atualização de 07/12/2026:** saiu na release **v1.139.0** (07/12): `en` está em `telas_principais` em `lib/i18n/registro.ts`, e o `CHANGELOG.md` registra "O inglês pode ser escolhido como idioma da organização e do perfil". Com isso, a exigência da FAQ fica atendida e o envio pode ir ao Rafael como lançamento de uma semana. A ordem é a do plano: o awesome-selfhosted, que está pendente, vem antes, e o AlternativeTo vai em outra semana.

Exige conta no site. Sem custo, sem trava de idade.

- **Nome:** DeskcommCRM
- **Categoria:** CRM / Customer Support
- **Licença:** Open Source (MIT)
- **Plataformas:** Self-Hosted, Web, Docker
- **Alternativa a:** Kommo, Intercom, Octadesk, HubSpot, Zendesk
- **Descrição:** *Open-source AI sales OS for WhatsApp. AI agents answer, qualify and move deals inside a CRM you host yourself. Multi-tenant with row-level security, LGPD by design, MIT-licensed with no paid tier.*

---

## 4. LibHunt 🟢 pode ir agora

Indexa automaticamente a partir do GitHub e aceita submissão. Sem custo.

**Caminho de submissão:** não existe um "adicionar projeto" avulso em evidência. O caminho documentado é abrir um projeto já listado que seja parecido, clicar em **Suggest alternative** e mandar a URL do nosso repositório. Existe também um formulário em `libhunt.com/site/project_submit`.

⚠️ **Expectativa calibrada:** o ranqueamento deles é movido por menções e atividade do repositório, não pela listagem. Estar lá, sozinho, move pouco. É um item barato de fazer, não uma alavanca.

⚠️ Os sites por categoria do LibHunt (incluindo `selfhosted.libhunt.com`) são espelhos de listas *awesome*. **Não confirmado** se o de self-hosted é gerado a partir do `awesome-selfhosted` — o site devolve 403 para automação e a sondagem não fechou. Se for, entramos lá de graça junto com o PR de novembro, e submeter agora é redundante. Conferir manualmente antes de gastar o esforço.

Os topics do repositório já estão saturados (20 de 20 usados), que é a fonte que eles leem.

---

## 5. Avaliados e descartados

Registrado para ninguém revisitar:

| Diretório | Por quê |
|---|---|
| [`btw-so/open-source-alternatives`](https://github.com/btw-so/open-source-alternatives) | **Abandonado.** 8,6 mil estrelas atraem, mas o último merge foi em **novembro de 2024** e há **37 PRs abertos** sem resposta desde então. A seção de CRM tem uma única entrada. PR ali é trabalho que ninguém lê. |
| `awesome-crm` | **Não existe** com peso relevante. A maior que leva esse nome tem 6 estrelas. |

---

## 6. Radar semanal

Toda segunda: as 10 buscas-alvo, as menções novas e as listagens desatualizadas. Para cada listagem velha fica pronto o pedido de correção a quem a mantém. **Quem envia** depende do canal: issue no GitHub sai pela conta do robô; formulário, "claim" com conta ou e-mail vai ao Plane para o Rafael.

### 2026-12-28 · main `0cb7b93`, release v1.177.0 (24/12), 5.851 estrelas

**Origens do tráfego no GitHub (14 dias):** github.com 2.257 · Google 1.500 · youtube.com 1.253 · deskcomm.com.br 429 · chatgpt.com 109 · Bing 51 · Brave 43 · web.whatsapp.com 34 · club.automatiklabs.com.br 24 · l.meta.ai 19. As mesmas 10 origens da semana passada, **sem nenhum diretório**. O Google segue caindo (1.785 → 1.500; eram 3.801 em 16/11). O YouTube subiu (1.063 → 1.253) e o chatgpt.com ficou estável (106 → 109).

**Site: destravado em 22/12.** Os PRs deskcomm-site#17 a #22 entraram, e o #24 tirou o `noindex`. Conferido em 28/12 no `www`: `sitemap.xml` (625 URLs), `llms.txt` e `robots.txt` respondem **200**, a home tem JSON-LD, e home, `/en`, `/es` e `/changelog` saem sem `noindex`. Uma busca restrita a `deskcomm.com.br` já devolve uma página do site (`/en/course`). É a primeira medição depois da liberação, com 6 dias no ar. O deskcomm-site#27 (título e cartão do curso) está aberto, com o CI verde, à espera da revisão e da autorização de deploy na Vercel.

**Buscas-alvo** (busca na web, 28/12):

| Busca | O DeskcommCRM aparece? | Mudou desde 21/12? |
|---|---|---|
| CRM open source | não | não (itsfoss, monday, SourceForge, Bitrix24, Capterra, EspoCRM, TechRepublic, itpro) |
| CRM open source WhatsApp | não | não (Bitrix24, Odoo, dev.co/wacrm, znicrm.com, Frappe, Krayin) |
| alternativa Kommo | não | não (G2, respond.io, AlternativeTo, Capterra, Software Advice, GetApp) |
| alternativa Octadesk | não | não (InvGate, Capterra, G2, GetApp, b2bstack, CB Insights, SocialHub) |
| CRM self-hosted | não | não (Bitrix24, Frappe, Baserow, NocoBase, Relaticle, Krayin, openalternative.co, elest.io) |
| CRM com agentes de IA | não | não (Agendor, AIMultiple, monday, folk, ClickUp, Breakcold, Creatio, Lark) |
| open source CRM WhatsApp | não | não para nós (o OpenConduit saiu; Bitrix24, Odoo, dev.co/wacrm, Frappe, Vtiger) |
| Kommo alternative open source | não | não (AlternativeTo, respond.io, Capterra, stackshare) |
| self-hosted CRM AI agents | sim, pelo `README.en.md` (raw.githubusercontent.com) | não: o resumo da busca segue citando o DeskcommCRM por nome, ao lado de AgenticCRM e Relaticle |
| CRM para clínica WhatsApp | não | não (Kommo, Clint, SocialHub, respond.io, leadsales, Aurora) |

Leitura: o site ainda não aparece em nenhuma das 10. O bloqueio técnico acabou, então daqui em diante o que falta é tempo de indexação e página que responda a essas buscas (comparação e nicho, que passam pelo Plane antes).

**Menções e listagens** (conferidas em 28/12):

| Onde | Estado | Pedido de correção |
|---|---|---|
| everydev.ai | ⚠️ o campo Version mostra v1.177.0 (certo), mas a introdução ainda diz "The latest GitHub release listed is v1.80.0" | Texto (A), atualizado para a v1.177.0. |
| Railway, template de Youssef Siam | ❌ ainda fixado em v1.27.2; repositório sem push desde 15/09; agora **173 releases** atrás (até a v1.177.0) | Issue (B) pronta, **não aberta** (falta o OK no Plane). Texto atualizado: 173 releases e 699 arquivos `.sql` novos em `supabase/migrations/`. |
| opentools.ai | ✅ **corrigida**: agora diz "open-source (MIT)" e "Free on GitHub" | Nenhum. O pedido de "Claim Tool" sai da fila. |
| opensourcealternatives.to | ✅ 5,8 mil estrelas, MIT, "Last verified Dec 27, 2026" | Nenhum. |
| zentor.ai/blog/deskcommcrm | ❌ sem mudança (v1.19.0, 1.382 estrelas, "a documentação pública não diz" quais modelos) | Opcional, baixa prioridade. |
| zekaiwork.com, topai.tools, ai-tldr.dev | não conferidas: 403 para o robô | Textos (C) e (D) seguem prontos; o Rafael confere a página antes de enviar. |
| AlternativeTo | o endereço provável (`/software/deskcommcrm/`) responde 404 por uma rota de leitura e 403 por outra: indício, não prova, de que ainda não está listado | O Rafael busca pelo nome antes de enviar o pacote. |

Nenhuma menção nova encontrada nas buscas desta semana.

**TabNews:** nenhum título com "deskcomm" entre os 300 posts mais novos (desde 21/12). O lançamento do DEC-11 ainda não apareceu.

**Diretórios (frente 4)**

- **Glama:** continua não indexado (404 em 28/12). A decisão sobre o MCP embutido segue pendente.
- **`punkpeye/awesome-mcp-servers`:** nenhum PR (busca por "deskcomm", 28/12). Espera o Glama.
- **awesome-selfhosted:** elegível desde 27/11. Nenhum PR em `awesome-selfhosted-data` (busca por "deskcomm", 28/12). Quem escreve e abre é o Rafael.

**Plane fora do ar**: o túnel continua recusando a conexão (HTTP 000 em 28/12; sem resposta em todas as conferências desde 11/11). Os pedidos desta seção e das anteriores seguem prontos para criar quando ele voltar.

### 2026-12-21 · main `bb402d6`, release v1.168.0 (21/12), 5.789 estrelas

**Origens do tráfego no GitHub (14 dias):** github.com 2.239 · Google 1.785 · youtube.com 1.063 · deskcomm.com.br 548 · chatgpt.com 106 · Bing 54 · Brave 42 · web.whatsapp.com 41 · l.meta.ai 27 · club.automatiklabs.com.br 26. Continua **sem nenhum diretório**. O Google segue caindo (2.028 → 1.785) e o github.com segue na frente. O chatgpt.com ficou estável (109 → 106). Entram na lista o l.meta.ai (links abertos de dentro do Meta AI) e o club.automatiklabs.com.br (área de membros, fechada, sem como ver o contexto do link). Saem o gitdiagram.com e o l.instagram.com.

**Site:** `www.deskcomm.com.br/sitemap.xml` e `/llms.txt` continuam **404**, e o apex ainda responde 308 no `robots.txt`. A home ainda sai `noindex, nofollow`. deskcomm-site#17 a #22 seguem abertos, esperando o Rafael aprovar o CI e o deploy de fork. O #17 está parado há 6 semanas.

**Buscas-alvo** (busca na web, 21/12):

| Busca | O DeskcommCRM aparece? | Mudou desde 14/12? |
|---|---|---|
| CRM open source | não | não (itsfoss, monday, SourceForge, Bitrix24, Capterra, EspoCRM, TechRepublic, itpro) |
| CRM open source WhatsApp | não | não (Bitrix24, Odoo, dev.co/wacrm, znicrm.com, Frappe, Krayin, Vtiger) |
| alternativa Kommo | não | não (G2, respond.io, AlternativeTo, Capterra, Software Advice, SleekFlow) |
| alternativa Octadesk | não | não (InvGate, Capterra, G2, b2bstack, CB Insights, SocialHub) |
| CRM self-hosted | não | não (Bitrix24, Frappe, Baserow, NocoBase, Relaticle, Krayin, openalternative.co, elest.io) |
| CRM com agentes de IA | não | não (Agendor, AIMultiple, monday, folk, ClickUp, Breakcold, Creatio, Lark) |
| open source CRM WhatsApp | não | não (OpenConduit no GitHub, Odoo, dev.co/wacrm, Bitrix24, README do wacrm) |
| Kommo alternative open source | não | não (AlternativeTo, respond.io, Capterra, stackshare) |
| self-hosted CRM AI agents | sim, pelo `README.en.md` (raw.githubusercontent.com) | não: o resumo da busca ainda cita o DeskcommCRM por nome, ao lado de Relaticle, AgenticCRM e Comp AI CRM |
| CRM para clínica WhatsApp | não | não (Kommo, Clint, SocialHub, respond.io, leadsales) |

Leitura: nada mudou em relação à semana passada. Enquanto a home sair `noindex` e os PRs do site estiverem parados, o site não tem como entrar nessas buscas.

**Menções e listagens** (conferidas em 21/12):

| Onde | Estado | Pedido de correção |
|---|---|---|
| everydev.ai | não conferido: a página respondeu 429 (limite de acesso) ao robô em 21/12 | Texto (A) atualizado abaixo para a v1.168.0. |
| Railway, template de Youssef Siam | ❌ ainda fixado em v1.27.2; repositório sem commit desde 15/09; agora **161 releases** atrás (até a v1.168.0) | Issue (B) pronta, **não aberta** (falta o OK no Plane). O texto (B) agora sai com "v1.168.0 (2026-12-21)", "161" e "689" (arquivos `.sql` novos em `supabase/migrations/` entre v1.27.2 e v1.168.0). |
| opensourcealternatives.to | ✅ página responde 200 | Nenhum. |
| AlternativeTo | não deu para confirmar que o projeto ainda não está listado: a página respondeu 403 (bloqueio anti-robô) | O Rafael confere antes de enviar o pacote. |

Nenhuma menção nova encontrada nas buscas desta semana.

**TabNews:** nenhum post com "deskcomm" entre os 100 mais novos (até 19/12). O lançamento do DEC-11 ainda não foi publicado.

**Diretórios (frente 4)**

- **Glama:** continua não indexado (404 em 21/12). A decisão sobre o MCP embutido segue pendente.
- **`punkpeye/awesome-mcp-servers`:** nenhum PR (busca por "deskcomm", 21/12). Espera o Glama.
- **awesome-selfhosted:** elegível desde 27/11. Nenhum PR nem issue em `awesome-selfhosted-data` (busca por "deskcomm", 21/12). Quem escreve e abre é o Rafael.

**Plane fora do ar**: o túnel continua sem responder (HTTP 000 em 21/12, a 16ª conferência seguida desde 11/11). Os pedidos desta seção e das anteriores seguem prontos para criar quando ele voltar.

### 2026-12-14 · main `88dab55`, release v1.148.0 (13/12), 5.746 estrelas

**Origens do tráfego no GitHub (14 dias):** github.com 2.118 · Google 2.028 · youtube.com 1.258 · deskcomm.com.br 475 · chatgpt.com 109 · Brave 71 · l.instagram.com 47 · web.whatsapp.com 46 · Bing 40 · gitdiagram.com 25. Continua **sem nenhum diretório**. O **chatgpt.com subiu de 67 para 109 visitas** (98 únicas) e passou o Brave: é a 5ª origem. Pela primeira vez desde o início do radar (16/11) o github.com passa o Google, que vem caindo semana a semana (3.801 → 3.238 → 2.577 → 2.262 → 2.028). Entra a gitdiagram.com (gera diagrama do repositório, não é diretório); sai o instagram.com.

**Site:** `www.deskcomm.com.br/sitemap.xml` e `/llms.txt` continuam **404** (o apex responde 308 → www → 404). `robots.txt` responde 200. A home ainda sai `noindex, nofollow` e sem JSON-LD. deskcomm-site#17 a #21 seguem abertos, esperando o Rafael aprovar o CI e o deploy de fork. O #17 está parado há 5 semanas.

**Buscas-alvo** (busca na web, 14/12):

| Busca | O DeskcommCRM aparece? | Mudou desde 07/12? |
|---|---|---|
| CRM open source | não | não (SourceForge, Bitrix24, monday, itsfoss, itpro, TechRadar, EspoCRM) |
| CRM open source WhatsApp | não | pouco: OpenConduit e wacrm (README no GitHub e dev.co) continuam; entra o znicrm.com (página de fornecedor) |
| alternativa Kommo | não | não (G2, respond.io, AlternativeTo, Capterra, Software Advice, SleekFlow) |
| alternativa Octadesk | não | não (InvGate, Capterra, G2, b2bstack, SocialHub, CB Insights) |
| CRM self-hosted | não | não (Bitrix24, Frappe, Baserow, NocoBase, Relaticle, Krayin, openalternative.co) |
| CRM com agentes de IA | não | não (Agendor, monday, folk, ClickUp, Breakcold, Creatio, Pipedrive) |
| open source CRM WhatsApp | não | não (Bitrix24, Odoo, dev.co/wacrm, Frappe, Krayin, Vtiger) |
| Kommo alternative open source | não | não (AlternativeTo, respond.io, Capterra, stackshare) |
| self-hosted CRM AI agents | sim, pelo `README.en.md` (raw.githubusercontent.com) | o resumo da busca agora cita o DeskcommCRM por nome, ao lado de Relaticle, Comp AI CRM e AgenticCRM (este também com WhatsApp) |
| CRM para clínica WhatsApp | não | não (Kommo, Clint, SocialHub, respond.io, whautomate, leadsales) |

Leitura: o site oficial segue fora de todas as buscas, o que bate com o `noindex` e com os PRs do site parados. A única presença continua sendo o README em inglês do repositório, numa busca em inglês.

**Menções e listagens** (conferidas em 14/12; nenhuma foi feita por nós):

| Onde | O que diz | Estado | Pedido de correção |
|---|---|---|---|
| everydev.ai | campo "Version" em **v1.145.0**; o texto ainda diz "The latest GitHub release listed is v1.80.0" | ⚠️ o campo se atualiza sozinho, a frase não | Texto (A), atualizado abaixo para a v1.148.0. O Rafael envia pelo contato do site. |
| Railway, template de Youssef Siam | ainda fixado em v1.27.2; repositório sem push desde 15/09 | ❌ agora **136 releases** atrás (até a v1.148.0) | Issue (B) pronta, **não aberta** (falta o OK no Plane). O texto (B) agora sai com "v1.148.0 (2026-12-13)", "136" e "637" (arquivos `.sql` novos em `supabase/migrations/` entre v1.27.2 e v1.148.0). |
| **menção nova:** aitoolly.com (5 artigos de 13 a 17/09, em inglês e alemão) | "notícia" de lançamento: auto-hospedado, agentes de IA, WhatsApp via WAHA, multi-tenant, MCP, LGPD; autor "melgarafael"; cita o GitHub Trending | ✅ sem erro factual visível; não cita licença nem preço. Texto sem autor, com cara de gerado por modelo | Nenhum. Não pedir correção nem link. |
| topai.tools, opentools.ai, ai-tldr.dev, opensourcealternatives.to, productcool | aparecem na busca por "DeskcommCRM"; o resumo da busca ainda diz que "uma listagem diz freemium, outra diz grátis" | (D) sem mudança | (D) e (C) sem mudança (o (C) agora sai com ~5,7 mil estrelas). |
| ossinsight.io | página de análise automática do repositório | ✅ gerada pelos dados do GitHub | Nenhum. |

**TabNews:** nenhum post com "deskcomm" entre os 300 mais novos (até 06/12). O lançamento do DEC-11 ainda não foi publicado.

**Diretórios (frente 4)**

- **Glama:** continua não indexado (404 em 14/12, com e sem `@` no caminho). A decisão sobre o MCP embutido segue pendente.
- **`punkpeye/awesome-mcp-servers`:** nenhum PR (busca por "deskcomm", 14/12). Espera o Glama.
- **awesome-selfhosted:** elegível desde 27/11. Nenhum PR nem issue em `awesome-selfhosted-data` (busca por "deskcomm", 14/12). Quem escreve e abre é o Rafael.
- **AlternativeTo:** ainda não listado. O pacote do envio (para o Rafael) está pronto desde 10/12 e espera o Plane.

**Plane fora do ar**: o túnel continua sem responder (HTTP 000 em 14/12, a 13ª conferência seguida desde 11/11). Os pedidos desta seção e das anteriores seguem prontos para criar quando ele voltar.

### 2026-12-07 · main `5c4bd07`, release v1.139.0 (07/12), 5.685 estrelas

**Origens do tráfego no GitHub (14 dias):** Google 2.262 · github.com 2.056 · youtube.com 1.387 · deskcomm.com.br 431 · Brave 92 · l.instagram.com 70 · chatgpt.com 67 · Bing 37 · web.whatsapp.com 32 · instagram.com 19. Continua **sem nenhum diretório**. Entra o **chatgpt.com (67 visitas, 65 únicas)**: é a primeira vez que uma resposta do ChatGPT aparece entre as 10 origens. Sai a goodfirstissue.org.

**Site:** `www.deskcomm.com.br/sitemap.xml` e `/llms.txt` continuam **404** (o apex responde 308 → www → 404). A home ainda sai `noindex, nofollow` e sem JSON-LD. deskcomm-site#17 (sitemap), #18 (llms.txt), #19 (JSON-LD) e #20 (meta description) seguem abertos, esperando o Rafael aprovar o CI e o deploy de fork. O #17 está parado há quase 4 semanas.

**Buscas-alvo** (busca na web, 07/12):

| Busca | O DeskcommCRM aparece? | Mudou desde 30/11? |
|---|---|---|
| CRM open source | não | não (itsfoss, Bitrix24, monday, SourceForge, Capterra, EspoCRM) |
| CRM open source WhatsApp | não | **sim**: o opensourcealternatives.to saiu (Bitrix24, Odoo, Frappe, Krayin, wacrm) |
| alternativa Kommo | não | não (G2, respond.io, AlternativeTo, Capterra) |
| alternativa Octadesk | não | não (InvGate, Capterra, G2, b2bstack, SocialHub) |
| CRM self-hosted | não | não (Bitrix24, Frappe, NocoBase, Relaticle, Krayin, openalternative.co) |
| CRM com agentes de IA | não | não (Agendor, Salesforce, folk, monday, Creatio, Breakcold) |
| open source CRM WhatsApp | não | **sim**: o opensourcealternatives.to saiu (OpenConduit, wacrm, Odoo, Chaskiq) |
| Kommo alternative open source | não | não (AlternativeTo, respond.io, stackshare) |
| self-hosted CRM AI agents | sim, pelo `README.en.md` (raw.githubusercontent.com) | não |
| CRM para clínica WhatsApp | não | não (Kommo, Clint, SocialHub, respond.io) |

Leitura: a presença por terceiro nas duas buscas de WhatsApp durou uma semana. Concorrentes open source novos aparecem nelas (OpenConduit, wacrm), todos listados em agregadores como dev.co. O site oficial segue fora de todas as buscas.

**Menções e listagens** (conferidas em 07/12; nenhuma foi feita por nós):

| Onde | O que diz | Estado | Pedido de correção |
|---|---|---|---|
| everydev.ai | campo "Version" em **v1.129.0**; o texto e o `llms.txt` da página ainda dizem "latest GitHub release listed is v1.80.0" | ⚠️ sem mudança: a página se contradiz, e o `llms.txt` (que as IAs leem) ficou na v1.80.0 | Texto (A), com o pedido de "atualizar a frase da descrição para a release atual". O Rafael envia pelo contato do site. |
| Railway, template de Youssef Siam | ainda fixado em v1.27.2; repositório sem push desde 15/09 | ❌ agora **127 releases** atrás (até a v1.139.0) | Issue (B) pronta, **não aberta** (falta o OK no Plane). O texto (B) agora sai com "v1.139.0 (2026-12-07)", "127" e "601" (arquivos `.sql` novos em `supabase/migrations/` entre v1.27.2 e v1.139.0). |
| opensourcealternatives.to | correta (MIT, sem plano pago, ~5,7 mil estrelas); lista PostgreSQL e MySQL, o que bate com o banco externo MySQL que o produto conecta | ✅ | Nenhum. |
| topai.tools, opentools.ai, ai-tldr.dev | aparecem na busca por "DeskcommCRM"; o resumo da busca repete o "freemium" do topai.tools | (D) sem mudança; ai-tldr respondeu 429 ao robô | (D) e (C) sem mudança. |
| zentor.ai, zekaiwork.com, productcool, provenlabs.ai, ai.miraheze.org | não reconferidas uma a uma; nenhuma nova menção a elas na busca | igual | Igual. |

**TabNews:** nenhum post com "deskcomm" entre os 300 mais novos (até 30/11). O lançamento do DEC-11 ainda não foi publicado.

**Diretórios (frente 4)**

- **Glama:** continua não indexado (404 em 07/12). A decisão sobre o MCP embutido segue pendente.
- **`punkpeye/awesome-mcp-servers`:** nenhum PR (busca por "deskcomm", 07/12). Espera o Glama.
- **awesome-selfhosted:** elegível desde 27/11. Nenhum PR em `awesome-selfhosted-data` (busca por "deskcomm", 07/12). Quem escreve e abre é o Rafael.
- **AlternativeTo:** **destravado** pela v1.139.0 (inglês nas telas principais, ver §3). Entra na fila de lançamentos humanos, depois do awesome-selfhosted.

**Plane fora do ar**: o túnel continua sem responder (HTTP 000 em 07/12, a 10ª conferência seguida desde 11/11). Os pedidos desta seção e das anteriores seguem prontos para criar quando ele voltar.

### 2026-11-30 · main `28589fb`, release v1.129.0 (28/11), 5.616 estrelas

**Origens do tráfego no GitHub (14 dias):** Google 2.577 · github.com 2.294 · youtube.com 1.293 · deskcomm.com.br 405 · Brave 71 · l.instagram.com 52 · Bing 45 · instagram.com 17 · web.whatsapp.com 16 · goodfirstissue.org 15. Continua **sem nenhum diretório**. A perplexity.ai saiu da lista; entra a goodfirstissue.org (lista de issues para iniciantes, não é diretório de software).

**Site:** `www.deskcomm.com.br/sitemap.xml` e `/llms.txt` continuam **404**; a home ainda sai `noindex, nofollow` e sem JSON-LD. deskcomm-site#17 (sitemap), #18 (llms.txt) e #19 (JSON-LD) seguem abertos, esperando o Rafael aprovar o CI e o deploy de fork.

**Buscas-alvo** (busca na web, 30/11):

| Busca | O DeskcommCRM aparece? | Mudou desde 23/11? |
|---|---|---|
| CRM open source | não | não (itsfoss, monday, Bitrix24, Capterra, EspoCRM) |
| CRM open source WhatsApp | **sim**, por terceiro: opensourcealternatives.to/item/deskcommcrm | **sim**: antes não aparecia |
| alternativa Kommo | não | não (AlternativeTo, respond.io, G2, Capterra, SleekFlow) |
| alternativa Octadesk | não | não (InvGate, Capterra, G2, b2bstack, SocialHub) |
| CRM self-hosted | não | não (Bitrix24, NocoBase, Relaticle, Krayin, openalternative.co) |
| CRM com agentes de IA | não | não (Salesforce, folk, Breakcold, rework, Creatio) |
| open source CRM WhatsApp | **sim**, por terceiro: opensourcealternatives.to | **sim**: antes não aparecia |
| Kommo alternative open source | não | não (AlternativeTo, respond.io, stackshare) |
| self-hosted CRM AI agents | sim, pelo `README.en.md` (raw.githubusercontent.com) | não |
| CRM para clínica WhatsApp | não | não (Kommo, Clint, SocialHub, respond.io) |

Leitura: a listagem do opensourcealternatives.to já puxa o projeto para as duas buscas de WhatsApp. O site oficial segue fora de todas (404 no sitemap e `noindex`).

**Menções e listagens** (conferidas em 30/11; nenhuma foi feita por nós):

| Onde | O que diz | Estado | Pedido de correção |
|---|---|---|---|
| everydev.ai | campo "Version" agora mostra **v1.129.0**, mas o texto ainda diz "latest GitHub release listed is v1.80.0" | ⚠️ meio corrigida: a página se contradiz | Texto (A), trocando o pedido para "atualizar a frase da descrição para a release atual". Rafael, pelo contato do site. |
| Railway, template de Youssef Siam | ainda fixado em v1.27.2; repositório sem push desde 15/09 | ❌ agora **117 releases** atrás (publicadas depois da v1.27.2 até a v1.129.0) | Issue (B) pronta, **não aberta** (falta o OK no Plane). O texto (B) abaixo já sai com a release "v1.129.0 (2026-11-28)", a contagem "117" e as migrações "554" (arquivos `.sql` novos em `supabase/migrations/` entre v1.27.2 e v1.129.0). |
| zentor.ai/blog/deskcommcrm | v1.19.0 | ❌ sem mudança | Igual: baixa prioridade, sem contato editorial. |
| opensourcealternatives.to | correta; agora aparece em duas buscas-alvo | ✅ | Nenhum. |
| topai.tools, zekaiwork.com, ai-tldr.dev | 403 para robô em 30/11 | não reconferidas | (D) e (C) sem mudança. |
| opentools.ai, productcool, provenlabs.ai, ai.miraheze.org | sem mudança desde 23/11 | igual | Igual. |

Uma menção nova (um site comercial usando o nome do produto) foi levada ao mantenedor por canal privado, por envolver outra pessoa.

**Diretórios (frente 4)**

- **Glama:** continua não indexado (404 em 30/11). A decisão sobre o MCP embutido segue pendente.
- **`punkpeye/awesome-mcp-servers`:** nenhum PR (busca por "deskcomm", 30/11). Espera o Glama.
- **awesome-selfhosted:** **elegível desde 27/11** (v1.0.0 em 27/07, release atual v1.129.0, instalação do zero conferida pelo Guardião). Nenhum PR em `awesome-selfhosted-data` (busca por "deskcomm", 30/11). O `CONTRIBUTING.md` deles proíbe agente de escrever a entrada ou o texto do PR: quem escreve e abre é o Rafael.

**Plane fora do ar**: o túnel continua recusando conexão (HTTP 000 em 30/11, a 7ª conferência seguida desde 11/11). Os pedidos desta seção e da anterior seguem prontos para criar quando ele voltar.

### 2026-11-23 · main `3fb7bc7`, release v1.124.0 (23/11), 5.526 estrelas

**Origens do tráfego no GitHub (14 dias):** Google 3.238 · github.com 2.634 · youtube.com 1.387 · deskcomm.com.br 523 · Brave 74 · Bing 65 · l.instagram.com 43 · deskcomm.automatiklabs.com.br 25 · instagram.com 23 · perplexity.ai 12. Continua **sem nenhum diretório** entre as 10 primeiras origens. A perplexity.ai entra na lista: uma resposta de IA já manda gente ao repositório.

**Site:** `www.deskcomm.com.br/sitemap.xml` e `/llms.txt` continuam **404** (o apex responde 308 → www → 404). Os PRs que resolvem isso, deskcomm-site#17 (sitemap) e #18 (llms.txt), estão abertos e esperam o Rafael aprovar o CI e o deploy de fork. O `noindex` ainda está nos layouts.

**Buscas-alvo** (busca na web, 23/11):

| Busca | O DeskcommCRM aparece? | Mudou desde 16/11? |
|---|---|---|
| CRM open source | não | não (itsfoss, monday, Bitrix24, Capterra, EspoCRM) |
| CRM open source WhatsApp | não | não (Bitrix24, Odoo, Frappe, Krayin, wacrm em dev.co) |
| alternativa Kommo | não | não (AlternativeTo, respond.io, G2, Capterra) |
| alternativa Octadesk | não | não (InvGate, Capterra, G2, b2bstack, SocialHub) |
| CRM self-hosted | não | não (Bitrix24, NocoBase, Relaticle, Krayin, openalternative.co) |
| CRM com agentes de IA | não | não (Salesforce, folk, Breakcold, rework, Creatio) |
| open source CRM WhatsApp | não | não (igual à busca em português) |
| Kommo alternative open source | não | não (AlternativeTo, páginas 1 a 14) |
| self-hosted CRM AI agents | **sim**, agora pelo próprio repositório: `README.en.md` (raw.githubusercontent.com) | sim: antes só por terceiros (zentor.ai, opensourcealternatives.to) |
| CRM para clínica WhatsApp | não | não (Kommo, Clint, SocialHub, respond.io) |

Leitura: o README em inglês já ranqueia na busca em inglês sobre agentes. O site segue fora de todas: sem sitemap e com `noindex`, não tem como entrar.

**Menções e listagens** (conferidas em 23/11; nenhuma foi feita por nós):

| Onde | O que diz | Estado | Pedido de correção |
|---|---|---|---|
| everydev.ai | "latest GitHub release listed is v1.80.0" | ❌ continua velha (atual: v1.124.0) | Texto (A) da semana passada, com a versão trocada para v1.124.0 (23/11). Rafael, pelo contato do site. |
| Railway, template de Youssef Siam | `UPSTREAM.md` ainda fixado em v1.27.2; repositório sem push desde 15/09 | ❌ agora **112 releases** atrás (publicadas depois da v1.27.2, de 15/09 17:16Z, até a v1.124.0; a v1.27.3 saiu no mesmo dia e entra na conta) | Issue (B) pronta, **não aberta**: falta o OK pedido no Plane. Trocar no texto "v1.113.0 (2026-11-15)" por "v1.124.0 (2026-11-23)", "99" por "112" e "463" por "528" (arquivos `.sql` novos em `supabase/migrations/` entre v1.27.2 e v1.124.0). |
| zentor.ai/blog/deskcommcrm | v1.19.0, 1.382 estrelas, "a documentação pública não diz" quais modelos | ❌ sem mudança | Igual: opcional, baixa prioridade, sem contato editorial. |
| zekaiwork.com | categoria "E-commerce" | ❌ não deu para reconferir (403 para robô em 23/11) | Texto (C), sem mudança. |
| opentools.ai | 4.156 estrelas, ainda sem licença | ❌ sem mudança | "Claim Tool", com conta: Plane. |
| **novo:** [topai.tools/t/deskcomm](https://topai.tools/t/deskcomm) ("What is DeskComm?") | WhatsApp, agentes de IA, MIT, instalador de um comando; preço **"freemium"** | ⚠️ "freemium" está errado: não existe versão paga (o README só cita VPS e Supabase como custo) | Página bloqueia robô (403). Vai ao Plane: o Rafael confere se há rota de edição e, se houver, envia o texto (D). |
| **novo:** [productcool.com/product/melgarafael-deskcommcrm](https://www.productcool.com/product/melgarafael-deskcommcrm), 11/09 | MIT, grátis, custos só de VPS e chaves de IA | ✅ correto | Nenhum. O site é ligado a um serviço pago de submissão em massa (DirSubmit): **não** usar. |
| opensourcealternatives.to, ai-tldr.dev, provenlabs.ai, ai.miraheze.org | sem mudança desde 16/11 | igual | Igual. |

**Diretórios (frente 4)**

- **Glama:** continua não indexado (404 em 23/11). A decisão sobre o MCP embutido segue pendente.
- **`punkpeye/awesome-mcp-servers`:** nenhum PR (busca por "deskcomm", 23/11). Espera o Glama.
- **awesome-selfhosted:** nenhum PR em `awesome-selfhosted-data` (busca por "deskcomm", 23/11). A janela abre em 27/11 (primeira release v1.0.0 em 27/07). Quem escreve e abre é o Rafael (seção 1).

**Plane fora do ar**: o túnel recusa conexão desde 11/11 (`curl` 56 / HTTP 000 em 11, 16, 18, 19 e 23/11). Por isso nenhum pedido desta seção chegou ao Rafael. Os itens ficam prontos para criar quando ele voltar: "correções de listagens" (A, C, D, claim do opentools, OK para a issue B) e "Glama: indexar o MCP embutido?".

(D) topai.tools, para o Rafael enviar se houver rota:

> Hi — the DeskComm listing (topai.tools/t/deskcomm) shows the pricing as freemium. DeskcommCRM is fully free and open source under MIT, with no paid tier: the only costs are your own server and AI API usage. Source: https://github.com/melgarafael/DeskcommCRM. Could you change it to Free / Open Source? Thanks — Rafael (maintainer)

### 2026-11-16 · main `9dea1ee`, release v1.113.0 (15/11), 5.427 estrelas

**Origens do tráfego no GitHub (14 dias):** Google 3.801 · github.com 2.629 · youtube.com 1.862 · deskcomm.com.br 651 · Brave 101 · Bing 83. **Nenhum diretório** aparece entre as 10 primeiras origens.

**Buscas-alvo** (busca na web, 16/11; os resultados podem variar por região e conta):

| Busca | O DeskcommCRM aparece? | Quem ocupa a vaga |
|---|---|---|
| CRM open source | não | SuiteCRM, EspoCRM, Odoo, Frappe, Krayin (listas da monday, Bitrix24, itsfoss, openalternative.co) |
| CRM open source WhatsApp | não | Frappe CRM + app WhatsApp, Krayin, add-on do Odoo, wacrm, Chatwoot |
| alternativa Kommo | não | leadsales, respond.io, Capterra/G2/GetApp, AlternativeTo (`/software/amocrm/`) |
| alternativa Octadesk | não | InvGate, Talqui, G2, Capterra, b2bstack |
| CRM self-hosted | não | Bitrix24, Twenty, Relaticle, Krayin, NocoBase, selfhostyourself.com |
| CRM com agentes de IA | não | Salesforce Agentforce, folk, Breakcold, Creatio, rework |
| open source CRM WhatsApp | não | igual à busca em português |
| Kommo alternative open source | não | AlternativeTo (páginas 1 a 14 de `/software/amocrm/`), respond.io, stackshare |
| self-hosted CRM AI agents | **sim, por terceiros**: `zentor.ai/blog/deskcommcrm` e `opensourcealternatives.to/item/deskcommcrm` | Relaticle, Twenty, AgenticCRM (MIT, WhatsApp), Evo CRM |
| CRM para clínica WhatsApp | não | Clint, SocialHub, Kommo (páginas próprias de saúde) |

Leitura: o site não aparece em nenhuma das 10 buscas. Isso é coerente com o `noindex` que ainda está nos layouts do `deskcomm-site` (ver o PR semanal de SEO). Em "alternativa Kommo" e "Kommo alternative open source", a AlternativeTo ocupa a primeira página: entrar lá (seção 3) é o atalho mais curto para essas duas buscas.

**Menções e listagens encontradas** (nenhuma foi feita por nós):

| Onde | O que diz | Estado | Pedido de correção |
|---|---|---|---|
| [everydev.ai/tools/deskcommcrm](https://www.everydev.ai/tools/deskcommcrm) | "latest release v1.80.0" | ❌ velha (atual: v1.113.0) | Não há rota de edição visível na página. Vai ao Plane: o Rafael pede a atualização pelo contato do site. Texto abaixo (A). |
| [railway.com/deploy/deskcommcrm](https://railway.com/deploy/deskcommcrm), de Youssef Siam ([repo](https://github.com/youssefsiam38/deskcommcrm-railway)) | `UPSTREAM.md`: "Release pinned v1.27.2, published 2026-09-15"; 2 deploys; repo parado desde 15/09 | ❌ velha, com 99 releases de atraso (publicadas depois de 15/09) | Issue no repositório do template, pela conta do robô: texto abaixo (B). Não foi aberta ainda. |
| [zentor.ai/blog/deskcommcrm](https://zentor.ai/blog/deskcommcrm) (antes moclaw.ai), 12/09, editado 21/10 | v1.19.0, 1.382 estrelas; diz que "os provedores de modelo não aparecem na documentação pública" | ❌ velha, e esse ponto está errado: o README cita OpenRouter, Anthropic e OpenAI (linha 96) | Não há contato editorial, só redes sociais. Vai ao Plane como opcional, e de baixa prioridade. |
| [provenlabs.ai/journal/…](https://provenlabs.ai/journal/deskcommcrm-open-source-whatsapp-crm-kommo-intercom-alternative), 11/09 | v1.18.1, ~1,3 mil estrelas | artigo datado; os números eram verdade na época | Nenhum: artigo com data não se corrige. |
| [zekaiwork.com/free-open-source/deskcommcrm](https://zekaiwork.com/free-open-source/deskcommcrm/), set/2026 | 3.644 estrelas, **categoria "E-commerce"** | ❌ categoria errada (é CRM / atendimento) e números velhos | Pelo formulário de contato do site, ou seja, Plane. Texto abaixo (C). |
| [opentools.ai/tools/deskcommcrm](https://opentools.ai/tools/deskcommcrm), 28/09 | 4.156 estrelas, **sem licença** ("confira a licença") | ❌ falta a MIT | Botão "Claim Tool", que exige conta: Plane. |
| [opensourcealternatives.to/item/deskcommcrm](https://www.opensourcealternatives.to/item/deskcommcrm) | 5,4 mil estrelas, MIT, "alternative to HubSpot Sales Hub", conferido em 14/11 | ✅ em dia | Nenhum. Atenção: é um site **diferente** do `opensourcealternative.to` da seção 2. O link de deploy aponta para a Hostinger (afiliado deles), e não para a HostGator, que é a parceira. |
| [ai-tldr.dev/tools/deskcomm-crm](https://ai-tldr.dev/tools/deskcomm-crm/) | 5,4 mil estrelas, MIT, passos de instalação iguais aos do README | ✅ em dia | Nenhum. |
| [ai.miraheze.org/wiki/DeskcommCRM](https://ai.miraheze.org/wiki/DeskcommCRM), editado em 15/11 | artigo longo, **sem nenhuma referência** | ⚠️ não citado | Nenhum. Wiki sobre o próprio projeto não se edita (conflito de interesse). |

**Diretórios (frente 4)**

- **Glama:** o repositório **não está indexado** (`glama.ai/mcp/servers/melgarafael/DeskcommCRM` → 404, em 16/11). Não há API pública de submissão: o botão "Add Server" exige login. Além disso, o servidor MCP do DeskcommCRM é a rota `app/api/mcp/route.ts` dentro do app, com autenticação Bearer de um tenant. Ele não sobe sozinho, sem Supabase, então a inspeção automática que dá o selo de score provavelmente não consegue listar as ferramentas. Antes de submeter, é preciso decidir se vale a pena (vai ao Plane).
- **`punkpeye/awesome-mcp-servers`:** depende do Glama, e a lista aceita servidores "que você instala e roda". Nenhum PR nosso aberto ou fechado (busca por "deskcomm", 16/11). Fica para depois do Glama.

**Textos de correção prontos**

(A) everydev.ai, para o Rafael enviar:

> Hi — the DeskcommCRM listing (everydev.ai/tools/deskcommcrm) says "The latest GitHub release listed is v1.80.0" in its description, while the Version field already shows a newer one. The current release is v1.177.0 (2026-12-24): https://github.com/melgarafael/DeskcommCRM/releases. Could you update that sentence (it also appears in the page's llms.txt)? Thanks — Rafael (maintainer)

(B) Issue em `youssefsiam38/deskcommcrm-railway`, título "Upstream DeskcommCRM pinned to v1.27.2; current release is v1.177.0":

> Hi Youssef, thanks for packaging DeskcommCRM for Railway. `UPSTREAM.md` pins v1.27.2 (2026-09-15). Upstream is now at v1.177.0 (2026-12-24), and 699 database migration files were added since then, so a fresh deploy from this template starts 173 releases behind. Would you consider bumping the pin? `CHANGELOG.md` in the main repo lists what changed per release. Happy to answer questions about the upgrade path. — DeskcommCRM maintainers' bot (deskcomm-bot)

(C) zekaiwork.com, pelo formulário de contato, para o Rafael enviar:

> Hi — the DeskcommCRM page (zekaiwork.com/free-open-source/deskcommcrm/) files it under E-commerce. It is a CRM / customer-support tool (WhatsApp sales with AI agents); e-commerce is only one optional integration. Star count is also stale (3,644; now ~5.9k). Could you move it to CRM? Thanks — Rafael (maintainer)

---

## O que NÃO fazer

- **Não pagar por estrelas nem incentivar star com brinde.** Viola a Acceptable Use Policy do GitHub, e a medição é brutal: **90,42% dos repositórios com campanha de estrelas falsas foram deletados** pelo GitHub, contra 5,03% de baseline. O efeito positivo dura menos de dois meses e depois vira passivo.
- **Não fazer seeding coordenado no Reddit.** A moderação por IA detecta o padrão, a FTC trata endosso não divulgado como prática enganosa, e — o pior — threads denunciando astroturfing ranqueiam para a busca da marca e **persistem nas respostas de IA**. O tiro pela culatra também vira citação, permanente.
- **Não perseguir o GitHub Trending como meta.** Os critérios nunca foram publicados. O limiar de "30 a 40 estrelas em 1-2 horas" que o meio repete vem de **um post de blog de 2017 sobre um único repositório**.

---

*Última atualização: 28 de dezembro de 2026: radar semanal (seção 6), site liberado para indexação, opentools.ai corrigida e textos (A), (B) e (C) atualizados para a v1.177.0. Antes: 21 de dezembro de 2026, radar semanal e textos para a v1.168.0; 14 de dezembro de 2026, radar semanal, menção nova no aitoolly.com e textos para a v1.148.0; 7 de dezembro de 2026, radar semanal, AlternativeTo destravado pela v1.139.0 e texto (B) com 127 releases; 30 de novembro de 2026, radar semanal, awesome-selfhosted elegível e texto (B) com 117 releases; 23 de novembro de 2026, radar semanal; 16 de novembro de 2026, radar semanal e AlternativeTo segurado; e 28 de julho de 2026 — datas do awesome-selfhosted conferidas contra o template e os releases; `btw-so/open-source-alternatives` medido e descartado.*
