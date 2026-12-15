# Plano — Modo simples na configuração do agente

> Status: Fases 1, 3 e 4 entregues (#5431, por @ThiagoBarbosa05, levado num PR substituto em
> 01/12). Fase 2 (modelos) segue no #5434. Destino: **núcleo** — é reorganização da tela
> existente, não recurso novo.

## O que foi entregue, e onde difere da proposta

- **Modo inicial (doc 434, opção C):** agente NOVO abre no simples; agente que já tem ajuste fora
  do simples abre no avançado. Quem decide é `temConfiguracaoAvancada()` em `AgentForm.tsx`, com
  os padrões lidos de `versionCreateSchema` — inclui follow-up, gatilho/público, freios,
  prioridade, palavras de transferência, mensagens partidas, outra empresa de IA, outro modelo
  (contra `organizations.settings.llm`) e chave própria onde a instalação tem chave. A preferência
  do navegador (`localStorage`) só LIGA o avançado; nunca esconde o que está ligado no agente.
- **Sem `SecaoAvancada.tsx`:** o avançado é a grade de sempre, atrás de "Abrir configurações
  avançadas". Modo simples DESMONTA a grade (não só esconde), para nenhum campo existir duas vezes.
- **Sem atalho para o `TestPanel`** no simples: a aba "Teste" continua ao lado.
- **Avisos nos dois modos:** "modo de teste", "nenhum número conectado ainda" e "esse nome já
  existe" no campo aparecem também no simples.
- **Erro em campo escondido:** vira um aviso com o botão que abre o avançado (o desvio não grava
  preferência).
- **Instruções:** um só editor nos dois modos, sem `maxLength` (#3951) e com o contador.
- **MCP no simples:** só a leitura DECLARADA pelo servidor (`=== true`) se marca; o resto diz
  "marque pelas configurações avançadas".

## Problema

`app/app/ai/agents/[id]/_components/AgentForm.tsx` (~2000 linhas) mostra ~20 seções no mesmo nível
dentro do papel "Conversa com o cliente": identidade, modelo/credencial, número, 7 freios numéricos,
instruções, estilo, voz, ferramentas, bases, skills, gatilhos, visão, handoff (4 controles), casos,
propostas, follow-up, comandos do celular, servidor externo e servidores MCP. Quem cria um agente
"responde sobre eventos" precisa atravessar tudo isso, e a escolha de ferramentas do MCP — o que
mais importa para esse usuário — está no fim, recolhida.

## Princípios (não negociáveis)

1. **Um form, um save, um `ai_agent_versions`** (spec 16 §6). Modo simples é visibilidade, não
   outro caminho de gravação. Campo escondido mantém o valor que tem.
2. **Nada distribuído é removido.** Tudo que sai do modo simples vai para "Avançado".
3. **Sem schema novo.** Modelos de agente são objeto declarativo em TypeScript que preenche o
   estado inicial do form. O modo inicial vem do próprio agente (ver acima); `localStorage` só
   guarda quem prefere sempre o avançado.
4. Escrita de ferramenta MCP continua decisão explícita — o modo simples nunca liga escrita.

## Fase 1 — Separar simples × avançado no form (maior ganho, menor risco)

**Arquivos:** `AgentForm.tsx`, novo `_components/SecaoAvancada.tsx`.

Modo simples (padrão para agente novo; agente existente abre no modo onde foi salvo pela última
vez pelo usuário, default simples) mostra só, nesta ordem:

| Bloco | Conteúdo |
|---|---|
| 1. Quem é | Nome, descrição, número conectado |
| 2. Instruções | `SystemPromptEditor` |
| 3. De onde tira as respostas | `BasesDoAgente` + bloco do servidor externo/MCP (Fase 3) |
| 4. Passar para uma pessoa | só o interruptor `handoff_tool_enabled` |
| 5. Testar | atalho para o `TestPanel` |

Vai para `<SecaoAvancada>` (um `<details>` por grupo, fechado): provedor/modelo/credencial (com
padrão da organização), freios (max_steps, token_budget, cost_budget_cents, janelas de histórico,
debounce, intervalo), prioridade, estilo/bolhas, voz, visão, gatilhos, skills, ToolPicker de
ferramentas internas, palavras-chave/frase/limiar do handoff, casos, propostas, follow-up, comandos
do celular.

**Cuidado:** campo com erro de validação dentro do avançado fechado → abrir o grupo e rolar até ele
no submit (senão o save "falha sem motivo visível").

**Teste:** unit em `AgentForm.test.tsx` — (a) modo simples não renderiza os campos avançados;
(b) salvar no modo simples preserva valores avançados vindos de `initialData` (payload idêntico);
(c) erro em campo avançado abre o grupo.

## Fase 2 — Criar a partir de um modelo

**Arquivos:** novo `lib/ai/agents/modelos-de-agente.ts` (+ teste), `app/app/ai/agents/new/page.tsx`,
novo `app/app/ai/agents/new/_components/EscolherModelo.tsx`.

- Passo 0 do "Novo agente": cartões "Recomendar produtos pela conversa", "Recomendar pelo histórico
  de compras", "Responder sobre eventos", "Funcionamento das lojas", "Em branco".
- Cada modelo: `{ id, rotulo, descricao, instrucoes, padroes: Partial<FormState>,
  dicasDeFerramenta: string[] }`. `padroes` desliga o que não serve (propostas, follow-up, voz,
  casos); `dicasDeFerramenta` são substrings (`"produto"`, `"historico"`, `"pedido"`) usadas só para
  **pré-marcar** ferramentas MCP de leitura que existirem — nunca inventa nome.
- Textos das instruções sem marca (vigiado por `tests/unit/branding.test.ts`) e sem nicho fixo
  ("produtos", não "vinhos").
- O modelo escolhido só preenche o form; o save é o mesmo de hoje.

**Teste:** unit do catálogo (todo `padroes` é chave válida do form; nenhum liga escrita);
`EscolherModelo` → form com valores do modelo.

## Fase 3 — Ferramentas do MCP em destaque

**Arquivos:** `ServidorExternoNoAtendimento.tsx`, `ServidoresMcpDoAgente.tsx`.

- Mover o bloco para "De onde tira as respostas", lista **aberta** quando o servidor está ligado.
- Título com contador: "Ferramentas do seu sistema · 2 marcadas" (e "de 27" perto do teto
  `TETO_TOOLS_POR_AGENTE`).
- Rótulo legível em destaque (`buscar_produtos` → "Buscar produtos"), nome técnico pequeno abaixo.
- Modo simples: seletor Leitura/Escrita escondido; ferramenta entra como **Leitura**. Seletor e o
  interruptor de escrita só no avançado. Dois textos de ajuda viram uma linha.
- Aplicar `dicasDeFerramenta` do modelo na primeira carga da lista, se nada estiver marcado.

**Teste:** unit — modo simples marca como leitura; nunca grava escrita sem o avançado;
contador correto; pré-marcação só com ferramenta existente.

## Fase 4 — Abas de diagnóstico

`AgentTabs.tsx`: Execuções + Histórico + Propostas → uma aba "Desempenho" com sub-seções.
Abas finais: Configuração · Testar · Capacidades · Desempenho. Opcional; fazer por último.

## Prova (Definition of Done)

- `pnpm gov:verify` verde; `pnpm test:e2e` nas telas de agente.
- **QA visual** (`docs/doctrine/qa-visual.md`): banco fresco do baseline + `bootstrap-owner`, envs
  opcionais ausentes; criar os 4 agentes pelos modelos, conectar um MCP de teste com 2 ferramentas,
  testar pelo botão Testar. Evidência em `evidence/agente-modo-simples/`.
- Agente antigo aberto no modo simples e salvo sem mudança → versão com config idêntica.
- Fragmento em `.changes/` com efeito `capacidade_nova`.
- Atualizar `docs/testing/user-journey-map.md` e a skill `deskcomm-operacao` (onde ficam os campos).
- Navegação: nenhuma tela nova (o passo 0 é dentro de `/app/ai/agents/new`).

## Ordem e tamanho

1 PR por fase, nessa ordem: Fase 1 (~1–2 dias) → Fase 3 (~1 dia) → Fase 2 (~1–2 dias) → Fase 4
(~0,5 dia). Fase 1 e 3 já resolvem a queixa principal; Fase 2 resolve "não sei por onde começar".

## Riscos

- `AgentForm.tsx` é grande e muito tocado: atualizar com a `main` antes de cada fase.
- Mudança de layout quebra seletores de e2e existentes — rodar e2e local, não confiar só no unit.
- Modo simples escondendo valor não-padrão de agente antigo: mostrar aviso "Este agente tem
  ajustes avançados" com link para abrir.
