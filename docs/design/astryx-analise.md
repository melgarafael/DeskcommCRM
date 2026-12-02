# Astryx no DeskcommCRM — análise de migração do design system

> Análise de 02/12/2026. Nada foi instalado nem alterado no produto; este arquivo é a proposta.
> Fonte do Astryx: clone de `github.com/meta/astryx` (`main` de 02/12/2026) e os tarballs publicados
> `@astryxdesign/core@0.7.17` e `@astryxdesign/theme-neutral@0.7.17`, lidos e medidos localmente.

## 1. O que o Astryx é (verificado, não suposto)

| Pergunta | Resposta medida |
|---|---|
| Existe e é público? | Sim. `meta/astryx`, público, não arquivado, ~34 mil estrelas, commit em 02/12/2026 |
| Licença | **MIT** (`Copyright (c) 2026 Meta Platforms, Inc.`). Compatível com produto open source revendido em marca própria; basta manter o aviso de licença |
| Maturidade | **Beta**, versão `0.7.x`. Sem garantia de API estável: há `astryx upgrade --apply` com codemods justamente porque ela muda entre versões |
| Pacotes publicados (npm `latest`) | `@astryxdesign/core` 0.7.17, `@astryxdesign/theme-*` (7 temas), `@astryxdesign/cli` 0.7.17, `@astryxdesign/build` 0.7.17, `@astryxdesign/richtext` |
| **Não** publicados | `@astryxdesign/charts` e `@astryxdesign/vega` (só `canary`, `private: true` no repo), `@astryxdesign/lab`, **`@astryxdesign/template-icons`** (privado) |
| Peer deps | `react >=19`, `react-dom >=19`, **`@stylexjs/stylex ^0.19`** (o runtime vai no bundle; não exige plugin de build) |
| Tailwind 4 | Suportado oficialmente: CSS pré-compilado em `@layer astryx-base` / `astryx-theme` + `tailwind-theme.css` que faz ponte token→utilitário (`bg-surface`, `text-primary`, `rounded-lg`…) |
| Componentes | 150+ em `@astryxdesign/core/<Nome>` (subpath por componente → tree-shaking de JS por componente) |
| Ícones | Não há biblioteca própria: o tema registra ícones de terceiros. `theme-neutral` depende de **`lucide-react`** (já está no nosso `package.json`) |
| Tipografia | `theme-neutral` traz **Figtree** auto-hospedada (`fonts.css`, sem requisição externa) |
| Gráficos | `@astryxdesign/charts` (d3-scale/d3-shape) existe só como canary → **não usar em produção ainda** |
| i18n | `InternationalizationProvider` + `locales/pt-BR.json` e `es-ES.json` presentes (strings internas dos componentes: paginação, datas, busca) |
| Tema claro/escuro | `<Theme mode="light|dark|system">`, que escreve `data-theme` no `<html>` — **o mesmo atributo que o produto já usa** |
| Marca em runtime | `defineTheme({ tokens: { '--color-accent': [claro, escuro] } })` é documentado para "user branding" — casa com marca vinda do banco |
| Templates | 58 páginas em `packages/cli/assets/templates/pages` (emitidas por `astryx template <nome>`), mais blocos por componente |

### Peso medido

| Arquivo | Bruto | gzip |
|---|---|---|
| `@astryxdesign/core/astryx.css` (todos os componentes, monolítico) | 307 KB | **47,5 KB** |
| `@astryxdesign/theme-neutral/theme.css` | 30 KB | 4,2 KB |
| JS | por componente importado (subpath) | não medido — exige `next build` com uma tela piloto |

O CSS do Astryx **não é tree-shaken**: os 47,5 KB gzip entram em toda tela, somados ao CSS atual. É CSS, não JS
(não piora o ~3,1 MB de JS), mas é custo de primeira visita numa VPS pequena. Medir no piloto.

## 2. Três achados que decidem a estratégia

### 2.1 Colisão de nomes de token (bloqueador da troca direta)

Comparando os tokens declarados em `app/globals.css` com os de `theme-neutral/theme.css`, **11 nomes colidem**:

```
--color-accent  --color-border  --color-error  --color-info  --color-overlay
--color-success --color-warning --duration-fast --duration-slow --radius-full --radius-none
```

E colidem com **semântica diferente**: no Astryx `--color-success` é o preenchimento forte de status; no
produto é o tom base com `-bg`/`-fg` ao lado. O Astryx declara seus tokens em `@scope ([data-astryx-theme])`
(no wrapper `<Theme>`), e custom property herda do ancestral mais próximo — então **todo componente nosso
dentro do `<Theme>` passaria a ler o `--color-accent` do Astryx**, e todo componente Astryx fora dele leria o
nosso (`:root` sem layer vence o `:root` do `@layer astryx-base`). Instalar e embrulhar o app hoje repinta
o produto inteiro de forma errada, sem erro nenhum.

**Consequência:** a camada de tokens vem primeiro e é uma decisão única: o produto adota os **nomes do
Astryx como canônicos** e os 169 tokens atuais viram apelidos deles (ou o contrário, com prefixo). Recomendo
adotar os nomes do Astryx: é o que deixa a ponte `tailwind-theme.css` e os templates funcionarem sem tradução.

### 2.2 A marca própria cabe — pelo mecanismo que já existe

O produto já deriva uma rampa de 11 graus de um hex (`lib/branding/rampa.ts`) e emite CSS em runtime
(`lib/branding/css.ts`), sem `NEXT_PUBLIC_*`. O Astryx aceita marca em runtime de duas formas: `defineTheme()`
no cliente, ou simplesmente **CSS custom properties sobrepostas** (um tema Astryx *é* um conjunto de
overrides). A segunda é a que serve: `lib/branding/css.ts` passa a emitir também `--color-accent`,
`--color-accent-muted` etc. com o seletor `[data-astryx-theme]`, no servidor, no primeiro paint — sem flash e
sem JS extra. `branding()` continua nunca lançando; sem marca, cai no `theme-neutral` (ou num tema "Sage"
nosso construído com `astryx theme build`, que reproduz a identidade atual).

Restrições que continuam valendo e o teste já vigia: `tests/unit/branding.test.ts` (sem marca hardcoded, sem
`NEXT_PUBLIC_`, marca por prop), e o PDF de LGPD sem marca.

### 2.3 Templates não são instaláveis como estão

Os templates importam `@astryxdesign/template-icons`, que é **privado** (não está no npm), e alguns importam
`@astryxdesign/core/theme/tokens.stylex` (exige compilação StyleX, que este projeto não tem). Logo, template
**é referência de layout e composição**, copiada e adaptada (`astryx template <nome>` emite a fonte), com os
ícones trocados pela nossa fachada `lib/ui/icons.ts` e os estilos StyleX trocados por utilitários Tailwind.

## 3. Mapeamento componente atual → Astryx

Hoje: 22 primitivas shadcn (Radix) em `components/ui`, usadas em ~409 arquivos; ícones Phosphor via
`lib/ui/icons.ts`; toasts `sonner` (174 arquivos); gráficos `recharts`; DnD `@hello-pangea/dnd`; fluxos
`@xyflow/react`.

| Hoje | Astryx | Observação |
|---|---|---|
| `components/shell/Sidebar.tsx` + `MobileSidebar.tsx` | `AppShell` + `SideNav` + `NavItem`/`NavIcon` + `MobileNav` | Continua **projeção de `lib/navigation/catalogo.ts`** — o Astryx só desenha. Grupos do catálogo → seções colapsáveis do `SideNav`; `contador` → `Badge` no `NavItem`; `healthDot` → `StatusDot` |
| `TopBar.tsx`, `TenantSwitcher`, `UserMenu` | `TopNav` + `DropdownMenu` / `MoreMenu` + `Avatar` | |
| `CommandPalette.tsx` (⌘K, 385 linhas) | `CommandPalette` (+ `Group`, `Item`, `Empty`, `Footer`) | Mantém a fonte (catálogo); troca só o desenho |
| `ui/dialog`, `ui/alert-dialog` | `Dialog` + `DialogHeader`, `AlertDialog` | Confirmação destrutiva sempre em `AlertDialog` |
| `ui/sheet` | `Drawer` (desktop) / `BottomSheet` (celular) | Hoje uma só peça faz os dois papéis |
| `ui/dropdown-menu` | `DropdownMenu`, `MoreMenu` (⋯), `ContextMenu` | `ContextMenu` é novo: clique direito em card do Kanban e conversa |
| `ui/select` | `Selector` (simples), `MultiSelector`, `ComplexSelector`, `Typeahead` | |
| `ui/table` | `Table` (+ `Pagination`, `PowerSearch` para filtro) | `@tanstack/react-virtual` fica até o piloto provar a virtualização do Astryx (`core/src/virtualization`) |
| `ui/tabs` | `TabList` / `SegmentedControl` | Segmented para filtros de 2–4 estados (ex.: Abertas/Fila/Minhas) |
| `ui/input`, `textarea`, `label`, `switch` | `TextInput`, `TextArea`, `Field`/`FieldLabel`/`FieldStatus`, `Switch`, `FormLayout` | `Field` resolve rótulo + erro + ajuda — hoje repetido à mão |
| `ui/badge`, `avatar`, `card`, `skeleton`, `separator`, `tooltip`, `popover`, `scroll-area` | `Badge`/`Token`, `Avatar`/`AvatarGroup`, `Card`/`ClickableCard`/`SelectableCard`, `Skeleton`, `Divider`, `Tooltip`/`InfoTip`, `Popover`/`HoverCard`, `ScrollableArea` | 1:1 |
| `sonner` (174 arquivos) | `Toast` (`useToast` em `core/hooks`) | **Fase tardia**: 174 importações; trocar por um adaptador `lib/ui/toast.ts` primeiro, depois a implementação |
| `recharts` | **manter** | `@astryxdesign/charts` não é publicado. Recolorir o recharts com os tokens `--color-data-categorical-*` do Astryx já dá a mesma linguagem visual |
| `@hello-pangea/dnd` (Kanban) | **manter** | O template `kanban-board` desenha as colunas; o arrasto continua do pangea |
| `@xyflow/react` (fluxos de automação) | **manter** | Sem equivalente |
| Phosphor via `lib/ui/icons.ts` | Lucide (o que o `theme-neutral` registra) **ou** Phosphor registrado no tema | A fachada já existe ("permite swap futuro sem big-bang"). Recomendo **registrar os Phosphor no tema do Astryx** e não trocar 400 ícones: zero risco visual, zero dependência nova |
| Fonte atual | Figtree (`theme-neutral/fonts.css`, auto-hospedada) | Decisão de marca; dá para manter a atual sobrescrevendo `--font-*` |

## 4. Template por tela — o padrão e a usabilidade de cada uma

| Tela | Template de base | Padrão que fica | Melhorias de layout propostas |
|---|---|---|---|
| **Casca do app** | `shell-side-nav` (+ `shell-nav`) | `AppShell` com `SideNav` recolhível; no celular `MobileNav` + a `BarraInferior` atual | Barra lateral com 6 grupos do catálogo recolhíveis e estado lembrado; busca ⌘K visível no topo da barra; contadores (Fila, Casos) sempre no mesmo canto do item |
| **Inbox** (`app/app/inbox`) | `messaging-shell` (3 colunas) + `table-inbox` para o modo lista + `Chat*` (`ChatMessageList`, `ChatComposer`, `ChatSystemMessage`) | Lista ↔ conversa ↔ painel do CRM (`CRMSidePanel`) em `Resizable`; painel lateral vira `Drawer` abaixo de 1280px | Larguras redimensionáveis e lembradas; mensagens de sistema (handoff IA↔humano, janela de 24h) como `ChatSystemMessage`, separadas visualmente das do cliente; ações em lote numa `Toolbar` fixa. **Fase 4**, não piloto: é a tela mais usada e a de maior risco |
| **Kanban / Funil** (`app/app/kanban`) | `kanban-board` | Coluna = estágio; card = `ClickableCard` com `Avatar`, valor, `StatusDot` de SLA; `MoreMenu` no card; `ContextMenu` no clique direito | Cabeçalho da coluna com soma de valor e contagem; filtros em `Toolbar` acima do quadro; detalhe do lead abre em `Drawer` à direita sem sair do quadro |
| **Contatos** (`app/app/contacts`) | `table-filter` / `table-page` | `Table` + `PowerSearch` (filtros como tokens) + `Pagination`; seleção múltipla → `Toolbar` de lote; detalhe em `Drawer` | Filtros salvos visíveis como `Token`; coluna de etiquetas com `OverflowList` (+N); estado vazio com `EmptyState` e ação primária "Importar contatos" |
| **Detalhe do contato** (`contacts/[id]`) | `detail-page` / `work-item-detail` | `MetadataList` para os campos; `TabList` (Conversas, Negócios, Atividades, LGPD); linha do tempo com `List` | Ações principais no cabeçalho, destrutivas (anonimizar LGPD) só via `AlertDialog` com o texto da consequência |
| **Configurações** (hub do catálogo) | `settings-sidebar` | Navegação secundária à esquerda a partir das `section` do catálogo; formulário em `FormLayout` + `Field` | Barra de "salvar/descartar" fixa só quando há alteração; busca dentro de Configurações reutilizando o ⌘K |
| **Métricas / Análise** | `dashboard`, `dashboard-cohort-funnel`, `dashboard-scorecard` | `Grid` de `Card` com KPI; período em `SegmentedControl`; gráfico em recharts recolorido | Funil de conversão no padrão `cohort-funnel`; KPI com variação e régua declarada (fuso e janela) |
| **Onboarding** (`app/onboarding`, `get-started`) | `form-wizard` (+ `form-wizard-vertical`) | `Stepper` + `SelectableCard` para escolhas de nicho + `Banner` para o que falta | Progresso explícito "passo 2 de 5"; cada passo salvo ao avançar (voltar não perde nada). **P0** da doutrina de QA visual: só migra com prova `vps-fresh-onboarding` |
| **Login** | `login-split` | Formulário à esquerda, área da marca à direita (cor e logo da organização) | Marca do revendedor ganha espaço real na primeira tela |
| **Confirmações / exclusões** | `AlertDialog` | Sempre com o nome do objeto e a consequência | |

## 5. Restrições que a migração respeita

1. **Marca do banco, sem `NEXT_PUBLIC_*`.** Os overrides de token saem de `lib/branding/css.ts`, no servidor. Sem marca → tema padrão. `branding()` nunca lança.
2. **Claro e escuro.** `<Theme mode>` recebe a preferência que o `THEME_INIT_SCRIPT` de `app/layout.tsx` já resolve; os dois escrevem o mesmo `data-theme`, então é preciso um único dono (o script, no primeiro paint) e o `Theme` em `mode` controlado para não brigar.
3. **i18n.** `InternationalizationProvider` com o locale do `IdiomaProvider` (pt-BR, en, es) — os componentes do Astryx já trazem pt-BR e es-ES.
4. **Acessibilidade.** O Astryx tem suíte a11y própria; nossos testes de contraste (`tailwind-tokens.test.ts`, 4,5:1 nos dois temas) passam a ler os tokens novos.
5. **Peso.** Importar sempre por subpath (`@astryxdesign/core/Button`), nunca do barril `@astryxdesign/core`. Cada fase mede o First Load JS da rota no `next build` antes e depois; a regra é não aumentar. Durante a convivência pagamos dois sistemas (Radix + Astryx): por isso o piloto mede, e cada primitiva só sai do `package.json` quando o último consumidor sai.
6. **Tailwind 4 CSS-first.** A ordem de `@layer` do Astryx precisa ficar **acima** do `@import "tailwindcss"` (documentado por eles: abaixo, inverte a cascata em silêncio). `tests/unit/tailwind-tokens.test.ts` precisa aprender a camada nova — hoje ele exige que os blocos de token fiquem fora de `@layer`.
7. **Navegação.** O catálogo continua a única fonte; nenhuma tela nova fora dele (`navegacao-completude.test.ts`).
8. **Packaging.** Nenhuma mudança no Docker/compose: são dependências npm dentro da imagem já publicada.

## 6. Plano incremental

| Fase | Escopo | Reversível? | Prova |
|---|---|---|---|
| **0. Tokens** | Instalar `core`, `theme-neutral`, `@stylexjs/stylex`, `cli` (dev). Renomear/apelidar os 11 tokens que colidem; ordem de `@layer`; `branding/css.ts` emitindo também os tokens Astryx; tema Sage nosso | Sim (sem consumidor visível) | `tailwind-tokens`, `branding`, `branding-rampa`; tela atual idêntica antes/depois (captura) |
| **1. Piloto (uma tela)** | **Contatos** (`app/app/contacts/page.tsx`): `Table`, `PowerSearch`, `Drawer`, `DropdownMenu`, `AlertDialog`, `Toast`, `EmptyState` | Sim | Pela tela, claro e escuro, com uma marca de organização aplicada, em pt-BR e en; First Load JS da rota antes/depois |
| **2. Primitivas** | Reimplementar `components/ui/*` por dentro com Astryx mantendo a API atual (adaptadores) → as ~409 telas mudam sem editar cada uma | Por primitiva | Suíte unit + e2e |
| **3. Casca e navegação** | `AppShell`/`SideNav`/`TopNav`/`CommandPalette` projetando o catálogo | Sim | `navegacao-completude`, celular e desktop |
| **4. Telas, por jornada** | Kanban → Configurações → Métricas → Detalhe do contato → Onboarding (com prova P0) → Inbox por último | Por tela | Uma PR por tela, com evidência em `evidence/` |
| **5. Limpeza** | Remover Radix/`sonner`/`class-variance-authority` quando não houver consumidor | — | `pnpm build`, tamanho |

Por que **Contatos** como piloto: exercita as peças que mais se repetem no produto (tabela, filtro, gaveta,
menu, confirmação, toast, estado vazio), tem risco baixo comparado a Inbox e Kanban, e não depende das rotas
de conversas/negócios/ligações que estão sendo corrigidas em paralelo.

## 7. Riscos

- **Beta 0.x**: a API vai mudar. Fixar versão exata (`-E`) e atualizar com `astryx upgrade`; cada atualização vira PR com a suíte.
- **Convivência longa** paga dois sistemas no bundle; sem disciplina de fase, a convivência vira permanente.
- **Gráficos** do Astryx ainda não publicados: recharts continua.
- **`data-theme` com dois escritores** pode gerar flash de tema se o `Theme` não ficar em modo controlado.
- **Decisão de produto**: trocar o visual inteiro muda a cara do que o revendedor vende. Isso é upstream
  (`melgarafael/DeskcommCRM`) e precisa de acordo do mantenedor antes da fase 0 — um PR com 190 telas não é revisável,
  um PR de tokens + uma tela é.

## 8. Não medido nesta análise

- JS real por tela com Astryx (exige `next build` do piloto).
- Comportamento da virtualização do `Table` do Astryx com milhares de contatos.
- Compatibilidade do `Drawer`/`Dialog` do Astryx com o `Turbopack` do Next 16 em `next start` (o README cobre Next, não a versão 16 especificamente).
- Contraste do tema neutro do Astryx sob a rampa de marcas reais de clientes.

## 9. Resultado do piloto (Contatos, 02/12/2026)

### O que foi feito — e onde divergiu do plano

| Plano (§6) | Feito | Por quê |
|---|---|---|
| Renomear/apelidar os 11 tokens que colidem | **Não renomeados.** Uma ponte (`components/astryx/ponte.css`) traduz os nomes do Astryx para os nossos, e os 11 que colidem ficam de fora dela | Renomear mexeria em ~190 telas antes de provar uma. Como os 11 têm o MESMO nome, o Astryx já lê o nosso valor — apelidá-los criaria um ciclo |
| `branding/css.ts` emitindo tokens Astryx | **Não mudou.** A ponte é declarada no `body` (sem camada), onde a marca da organização já chega por `body:has([data-marca-org])` | A marca do banco flui sem tocar no resolvedor (que nunca pode lançar) |
| `theme-neutral` | **Não instalado** (removido antes do PR) | Sem consumidor: a cor vem da ponte, e o pacote trazia `lucide` junto |
| `Table`, `DropdownMenu`, `AlertDialog`, `EmptyState` | Feitos: tabela, menus de filtro, diálogo de exclusão (`Dialog purpose="required"`), dois estados vazios | — |
| `PowerSearch`, `Drawer`, `Toast` | **Não.** Busca é `TextInput`; os diálogos de criar/importar/sincronizar/mesclar seguem shadcn; toasts seguem `sonner` | Escopo do piloto: provar a convivência primeiro |
| pt-BR **e** en | Só **pt-BR** provado pela tela | `en` usa o catálogo embutido do Astryx; `tr`/`zh-CN` caem nele também |

Arquivos: `app/globals.css` (ordem de `@layer` antes do Tailwind), `components/astryx/{AstryxProvider.tsx,ponte.css}`,
`app/app/contacts/{page.tsx,_client.tsx}`, `components/contacts/ContactsTable.tsx`. O provedor fica na página de
Contatos, não no layout: o CSS do Astryx só entra quando alguém abre a tela.

Melhoria de usabilidade que veio junto: o vazio **com filtro** agora diz "Nenhum contato com estes filtros" e oferece
"Limpar filtros"; antes ele mandava esperar o WhatsApp. Marcar uma etiqueta não fecha o menu, e o E/OU só aparece
com duas ou mais.

### Medido (Playwright, `evidence/astryx-piloto/medicoes.json`)

| Caso | Resultado |
|---|---|
| Claro | acento `#506d48` no `body` e no escopo Astryx; botão primário `rgb(80,109,72)` texto branco; fonte Atkinson |
| Escuro (preferência do produto, não do sistema) | acento `#82a077`, superfície `#1d1c17`, texto do botão `rgb(22,21,16)` |
| Marca da organização no banco (`#1d4ed8`) | botão primário `rgb(29,78,216)` — sem rebuild, sem env |
| Tela que **não** migrou (`/app/kanban`) antes e depois de abrir Contatos | `main` padding 24px e `h1` margin 0 nos dois casos, com o CSS do Astryx carregado no segundo: a ordem de camadas segura |
| Filtro de etiquetas | menu continua aberto após 2 marcações; vip E clinica → 1 linha |
| Diálogo de exclusão | Esc não fecha (confirmação obrigatória) |
| Celular 390px | sem rolagem horizontal (`scrollWidth` 390), cabeçalho da tabela some, botões de ação 44×44 |
| Console | zero erros |

Testes: `tests/unit/branding.test.ts` (o nome do tema virou `produto` — `deskcomm` violava a catraca de marca),
`tests/unit/tailwind-tokens.test.ts`, `tests/unit/navegacao-completude.test.ts` e os testes de `ContactsTable` verdes.

### Ainda não medido

- **JS por rota** — `next build` não coube na RAM livre (~1,1 GB). É o número que decide a fase 2; medir no CI ou numa máquina maior.
- **DOM dos tooltips**: o `IconButton` do Astryx mantém um tooltip oculto por botão, três por linha. Com centenas de linhas isso pesa; medir antes de adotar o padrão no Inbox.
- Teclado e leitor de tela além dos papéis ARIA (o Playwright achou os controles por papel e nome, o que é necessário mas não suficiente).
- O selo "Cliente" usa a paleta de matizes do Astryx (`blue`), que a ponte não traduz para a marca.
