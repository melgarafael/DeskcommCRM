# Módulo Trabalhadores: desenho

*28/12/2026. Versão curta, para quem vai ler ou contribuir com o código.*

> **Superado.** Este é o desenho da primeira entrega, só com a base de dados, e fica aqui como histórico.
> O módulo hoje está no [guia de uso](../../runbooks/trabalhadores.md) e no
> [mapa do módulo](../../architecture/trabalhadores.architecture.json).

**Situação naquela entrega:** só a base de dados existia. O que está marcado como **planejado** ainda não
tinha sido construído.

## Intenção

Trabalhadores de IA que cuidam da operação de um negócio dentro do DeskcommCRM, por tarefas e
rotinas. O dono pede, o trabalhador faz, e o resultado volta como um relatório que dá para conferir:
os números batem com os das telas, e cada achado leva às conversas de onde saiu.

**Para quem:** dono ou gerente que não programa, na própria instalação.

É um módulo opcional, desligado por padrão, no molde do
[ADR-0002](../../adr/0002-tabelas-de-modulo-num-banco-so.md): quem não instala não ganha tabela, tela
nem custo.

## A primeira versão

**Vai fazer (planejado)**
- Um trabalhador, o **Analista**: lê os atendimentos de um período e entrega um relatório. Ele procura
  perguntas de clientes que ficaram sem resposta, clientes esperando retorno e motivos que aparecem nas
  conversas de negócios perdidos.
- Tarefa avulsa, com o pedido escrito pelo dono, e rotina diária ou semanal.
- Área própria no menu, com os relatórios e o que precisa de atenção.
- "Isso confere?" em cada achado. A resposta acompanha as próximas execuções.

**Não vai fazer**
- Falar com cliente, mover negócio, mudar agente ou alterar qualquer dado do CRM. O Analista só lê.
- Propor mudanças de configuração ou escrever código. Se vierem, terão desenho próprio.

## O que já existe nesta entrega

A migration `20261229170000_9842_trabalhadores_base.sql` e o código que cuida dos dados. Ninguém vê
nem instala nada ainda: o módulo está fora do catálogo e do menu.

| Tabela | O que guarda |
|---|---|
| `trabalhadores_equipe` | os trabalhadores da empresa |
| `trabalhadores_rotinas` | o pedido que se repete, com dia, hora e fuso |
| `trabalhadores_tarefas` | um pedido, sobre um período |
| `trabalhadores_execucoes` | cada tentativa e como terminou; a falha é um código, não uma frase |
| `trabalhadores_leituras` | qual conversa foi lida, quando e se foi inteira |
| `trabalhadores_relatorios` | período e contagens, sem texto |
| `trabalhadores_achados` | categoria, título e explicação |
| `trabalhadores_provas` | as conversas por trás de cada achado |
| `trabalhadores_correcoes` | se a gestão confirmou o achado, e o que respondeu |

As tabelas nascem em `fn_trabalhadores_provisionar()`. Todas têm `organization_id`, e nenhuma é lida
ou gravada pela sessão de quem usa o CRM: o acesso é do servidor. Uma leitura ou prova só aceita
conversa da mesma empresa.

O desenho das ligações está em
[`trabalhadores.architecture.json`](../../architecture/trabalhadores.architecture.json).

## Peças planejadas

| Peça | Papel |
|---|---|
| Fila e agendamento | transforma tarefa e rotina em execução, uma por vez, com prazo |
| Métricas | calcula e guarda os números que o relatório cita |
| Entrega do relatório | confere o relatório antes de publicar |
| Executor | roda o programa de IA em contêiner próprio, separado do atendimento |
| Conta de IA | a conta de IA que o trabalhador usa, separada da conta do atendimento |
| Telas | início, tarefas, rotinas e equipe |

## A regra dos números

1. O trabalhador não escreve números. Ele pede uma métrica; o servidor calcula, guarda o valor com
   definição, período e fuso, e monta a linha do relatório.
2. O relatório usa **os mesmos números das telas**, pela mesma função. Se a tela e o relatório
   divergirem, é defeito.
3. A quantidade de conversas de um achado é contada pelo sistema, a partir das provas.
4. Achado sem conversa de prova, lida naquela execução, não é publicado.
5. O relatório diz quantas conversas havia no período e quantas foram lidas.
6. Quando o registro não cobre o período pedido, aparece um traço com explicação, nunca zero.

Nesta entrega existem só os lugares onde as contagens e as provas ficam. O cálculo e a conferência são
planejados.

## Privacidade

Já funciona, no banco e no servidor:

- **O texto obedece à pessoa.** Ele sai dos achados e das correções ligados a ela quando o contato é
  anonimizado, excluído, marcado como pessoal ou fundido numa ficha pessoal. Contagens e datas ficam.
- **Prazo de guarda.** Uma tarefa sai com tudo que pende dela depois de 365 dias. O prazo muda em
  `TRABALHADORES_RETENCAO_DIAS`, com mínimo de 90 dias, e vale também com o módulo suspenso. Tarefa em
  andamento espera terminar.
- **Cópia do titular.** Quem pede os próprios dados recebe quando uma conversa dele foi lida por um
  trabalhador e se foi lida inteira. O texto escrito para a gestão não vai no arquivo.

## Ordem de construção

1. Base de dados e privacidade (**esta entrega**).
2. Fila, prazos e agendamento.
3. Métricas e entrega do relatório.
4. Executor e conta de IA, com limites de uso.
5. Telas e entrada no catálogo. Só aqui o módulo passa a poder ser instalado.

Cada parte entra em PR próprio. Coluna nova entra com `add column if not exists` dentro da
provisionadora, para alcançar quem já instalou.
