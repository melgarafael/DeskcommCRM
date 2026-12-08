# Fixture — original (português)

Par minúsculo para provar que o relatório de defasagem **detecta** o que falta.
Não é README de verdade e não é lido por nenhum outro teste.

## Instalar

```bash
bash hostgator-setup-kit/install.sh
```

## Atualizar

Pela tela, quando existe versão nova.

```bash
bash hostgator-setup-kit/update.sh
```

### Janela de manutenção

```bash
SYSTEM_UPDATE_WINDOW=*/5 2-5 * * *
SYSTEM_UPDATE_WINDOW_TZ=America/Sao_Paulo
```

## Testes

```bash
pnpm test:unit
```
