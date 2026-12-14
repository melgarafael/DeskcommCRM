---
impacto: nada_mudou
secao: corrigido
titulo: CSV imports keep tags from repeated rows for new contacts
---

When you choose to add tags to existing contacts, a contact created earlier in
the same import now receives tags from later rows, even if the rows are in the
same batch. A matching phone number still takes priority over an email address
that belongs to someone else. With the option off, duplicate rows are still skipped.

Credit to @samirhvbr.
