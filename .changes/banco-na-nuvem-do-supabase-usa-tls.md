---
impacto: nada_mudou
secao: alterado
titulo: A conexão com o banco na nuvem do Supabase usa TLS
---

A conexão direta do sistema com o banco na nuvem do Supabase é cifrada. Banco
próprio, na mesma máquina ou em outro provedor, segue o que o endereço de
conexão diz.

Você não precisa fazer nada. Para exigir certificado conferido, declare a CA e
use `sslmode=verify-full`: o passo está em `.env.example`, junto de
`SUPABASE_DB_URL`.
