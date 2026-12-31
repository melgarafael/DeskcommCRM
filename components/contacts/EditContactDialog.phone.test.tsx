import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { EditContactDialog } from "@/components/contacts/EditContactDialog";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import type { Contact } from "@/lib/types/contacts";

vi.mock("@/hooks/auth/AuthProvider", () => ({ useActiveOrg: () => ({ country: null }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (text: string) => text }));
vi.mock("@/hooks/tags/useDefinirCorDaEtiqueta", () => ({
  useDefinirCorDaEtiqueta: () => ({ definirCor: vi.fn() }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [], isError: false }),
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch: vi.fn() } }));

const contact = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Demo",
  email: "demo@example.test",
  phone_number: "+5511999998888",
  tags: [] as string[],
  custom_fields: {},
} as Contact;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.patch).mockResolvedValue({ data: contact });
});

function openEditor(initial = contact) {
  const client = new QueryClient();
  const onOpenChange = vi.fn();
  const dialog = (current: Contact) => (
    <QueryClientProvider client={client}>
      <EditContactDialog contact={current} open onOpenChange={onOpenChange} />
    </QueryClientProvider>
  );
  const { rerender } = render(dialog(initial));
  const user = userEvent.setup();
  return {
    user,
    phone: screen.getByLabelText("Telefone (DDD + número)"),
    save: () => user.click(screen.getByRole("button", { name: "Salvar" })),
    switchTo: (next: Contact) => rerender(dialog(next)),
    onOpenChange,
  };
}

it("sends null when the user clears a saved primary phone", async () => {
  const { user, phone, save } = openEditor();
  await user.clear(phone);
  await save();
  expect(apiClient.patch).toHaveBeenCalledWith(
    `/api/v1/contacts/${contact.id}`,
    expect.objectContaining({ phone_number: null }),
  );
});

it("omits the phone if the field started and ended blank", async () => {
  const { save } = openEditor({ ...contact, phone_number: null });
  await save();
  expect(apiClient.patch).toHaveBeenCalledTimes(1);
  expect(vi.mocked(apiClient.patch).mock.calls[0]?.[1]).not.toHaveProperty("phone_number");
});

it("still normalizes a replacement phone number", async () => {
  const { user, phone, save } = openEditor();
  await user.clear(phone);
  await user.type(phone, "(21) 99876-5432");
  await save();
  expect(vi.mocked(apiClient.patch).mock.calls[0]?.[1]).toHaveProperty("phone_number", "+5521998765432");
});

it("does not carry a pending removal over to a different contact", async () => {
  const { user, phone, save, switchTo } = openEditor();
  await user.clear(phone);
  const next = { ...contact, id: "other", phone_number: "+5521998765432" };
  switchTo(next);
  expect(phone).toHaveValue(next.phone_number);
  await save();
  expect(apiClient.patch).toHaveBeenCalledWith(
    `/api/v1/contacts/${next.id}`,
    expect.objectContaining({ phone_number: next.phone_number }),
  );
});

it("keeps the editor open when the server requires promoting an extra phone first", async () => {
  const failure = { code: "primary_phone_has_extras" };
  vi.mocked(apiClient.patch).mockRejectedValueOnce(failure);
  const { user, phone, save, onOpenChange } = openEditor();
  await user.clear(phone);
  await save();
  await waitFor(() => expect(vi.mocked(showApiError).mock.calls[0]?.[0]).toBe(failure));
  expect(onOpenChange).not.toHaveBeenCalled();
});
