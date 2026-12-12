---
impacto: nada_mudou
secao: corrigido
titulo: Guardas de papel e de segundo fator nas actions de onboarding, no QR do WhatsApp e nos agentes
---

Três famílias de guarda estavam incompletas, e todas as três guardavam escrita que
passa por cima da RLS.

**Onboarding.** O contexto compartilhado do wizard (`requireOnboardingCtx`) validava
sessão, vínculo com a organização e acesso de acompanhamento — e parava aí. Só que é
ele que habilita convidar gente **com papel**, publicar o agente padrão, trocar o quadro
do funil e gravar a memória da empresa, tudo pelo client de serviço. Passou a exigir
`admin` e `mfaEmDivida()`, a mesma régua de qualquer outra action de administração.
O layout da tela não substitui isso: layout decide o que a TELA mostra, e Server Action
é endpoint — quem forja o POST não passa por layout nenhum.

**QR do pareamento.** As duas rotas de QR (`/api/v1/onboarding/whatsapp/qr` e
`/api/v1/channel-sessions/[id]/qr`) exigiam sessão e organização ativa, enquanto as
irmãs de `pairing-code`, `reconnect` e `session` já exigiam `admin` e segundo fator.
A imagem do QR é o segredo do pareamento: quem a lê amarra um telefone ao canal da
empresa. As duas passam a pedir `requireRole("admin")` + `mfaEmDivida()` (a do onboarding
também `requireSupportWrite()`).

**Agentes.** Os três guardas de administração de agente — `app/app/ai/agents/_actions.ts`,
`app/app/ai/agents/[id]/_actions.ts` e `servidoresMcpDoAgente.ts` — checavam papel mas não
o segundo fator; publicar versão ou registrar servidor MCP externo saía com sessão `aal1`.
Agora cobram `mfaEmDivida()`, e as duas actions de agente também recusam acompanhamento
somente leitura.

**E o passo de leitura do quadro deixou de ser Server Action.** `dadosDoPasso` morava em
`montarQuadro.ts`, que tem `"use server"` — nesse módulo todo export vira endpoint público.
Como a função recebia o `orgId` de quem chamava e o entregava ao client de serviço, ela
lia o funil de qualquer organização e disparava a geração na chave de IA daquela empresa.
A leitura mudou para `lib/onboarding/quadro-do-passo.ts` (módulo comum, sem endpoint), e
a página do passo a chama no render com a organização da sessão. A escrita continua onde
estava.

Cobertura: `tests/unit/onboarding-exige-dono-e-segundo-fator.test.ts` prova a régua do
contexto (viewer e manager recusados, `mfa_required`, admin segue); os casos que já
existiam de aba antiga e de organização já configurada continuam valendo; e
`tests/unit/qr-agentes-e-quadro-cobram-a-guarda.test.ts` cobra a simetria das guardas
entre rotas irmãs — é a linha que some sem ninguém ver.
