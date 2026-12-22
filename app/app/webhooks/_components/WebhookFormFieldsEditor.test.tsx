import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vitest";

import type { WebhookFormField } from "@/lib/webhooks/formulario";

import { WebhookFormFieldsEditor } from "./WebhookFormFieldsEditor";

function Editor() {
  const [fields, setFields] = useState<WebhookFormField[]>([]);
  return <WebhookFormFieldsEditor fields={fields} onChange={setFields} />;
}

it("keeps focus while replacing a generated key and editing it after removing a question", async () => {
  const user = userEvent.setup();
  render(<Editor />);
  const add = screen.getByRole("button", { name: /Adicionar pergunta/ });
  await user.click(add);
  await user.click(add);

  const key = screen.getAllByLabelText("Chave enviada ao CRM")[1]!;
  await user.clear(key);
  await user.keyboard("servico");
  expect(key).toHaveFocus();
  expect(key).toHaveValue("servico");

  await user.click(screen.getAllByRole("button", { name: "Remover" })[0]!);
  const remaining = screen.getByLabelText("Chave enviada ao CRM");
  expect(remaining).toHaveValue("servico");
  await user.type(remaining, "_extra");
  expect(remaining).toHaveValue("servico_extra");
});
