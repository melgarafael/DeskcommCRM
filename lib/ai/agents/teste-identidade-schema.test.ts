import { expect, it } from "vitest";
import { testRunSchema } from "./validation";
const contact_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
it.each([
  { sample_contact: { phone: "5511999990000" }, contact_id },
  { contact_id: "telefone" },
])("recusa identidade inválida: %j", (extra) => {
  expect(testRunSchema.safeParse({ sample_message: "Qual o prazo?", ...extra }).success).toBe(
    false,
  );
});
it("aceita escolha explícita do contato para o teste", () => {
  expect(testRunSchema.safeParse({ sample_message: "Qual o prazo?", contact_id }).success).toBe(
    true,
  );
});
