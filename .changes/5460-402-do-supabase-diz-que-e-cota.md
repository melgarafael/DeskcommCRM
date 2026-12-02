---
impacto: capacidade_nova
secao: corrigido
titulo: Health › o 402 do Supabase passa a dizer que é cota do plano, com o runbook certo
---

Quando uma cota do plano grátis estoura — egress de 5 GB/mês é a mais comum —, o Supabase recusa o projeto inteiro com `402` até a virada do ciclo, e o `/api/v1/health` respondia o mesmo `resposta_inesperada` de um proxy devolvendo HTML: quem abria o health ia procurar proxy em vez de olhar a cota. Agora o check do banco sai com `causa: "cota_do_plano_estourada"` e `runbook` apontando para `docs/runbooks/custo-e-cota-do-supabase.md`, e a mensagem diz onde olhar (Settings → Usage), qual cota conferir (Egress, Storage, Database) e que reiniciar o projeto não resolve — ele está no ar. O campo `reason` continua exatamente o que era (`resposta_inesperada`), porque é o contrato de quem já monitora o health.

Se o seu monitor lê `checks.supabase.causa`, ele vai passar a ver também o valor `cota_do_plano_estourada`. Contribuição de @webtecnica (#5468).
