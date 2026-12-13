# Isolamento da fonte usada pelo Operador

Para registrar um fato no funil, a evidência precisa pertencer à organização, ao atendimento e ao trabalho de origem. Duas pessoas podem escrever exatamente a mesma frase. O identificador de uma mensagem de outra organização continua inválido mesmo quando a citação é idêntica.

## Como verificar

Em um checkout de testes com Docker, o comando abaixo cria atendimentos independentes em duas organizações de um PostgreSQL descartável. O teste lê as fontes pela consulta usada pelo Operador. Ele verifica que as duas referências legítimas funcionam, que a referência cruzada é recusada e que trocar a organização ou o trabalho de origem impede a leitura do checkpoint.

```sh
pnpm test:db tests/invariants/operator-evidence.security.test.ts
```

Para procurar segredos no diff final, use Gitleaks 8 na raiz do checkout, com `BASE` apontando para o commit de base do PR. O código de saída e o SARIF permitem conferir essa varredura separadamente do teste de isolamento.

```bash
set -euo pipefail
git diff --no-ext-diff "$BASE" HEAD | gitleaks stdin --redact --report-format sarif --report-path /tmp/fonte-do-operador.sarif
```
