import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { PeopleEmailCombobox } from "../components/PeopleEmailCombobox.js";
import type { PersonSuggestion } from "../lib/api.js";

const HUGO: PersonSuggestion = {
  id: "u2",
  email: "hugo.martensson@example.org",
  name: "Hugo Martensson",
};

function Host({
  suggestions = [HUGO],
  onSubmit = vi.fn(),
}: {
  suggestions?: PersonSuggestion[];
  onSubmit?: () => void;
}) {
  const [value, setValue] = useState("");
  return (
    <PeopleEmailCombobox
      label="Person's email"
      placeholder="colleague@example.com"
      value={value}
      onChange={setValue}
      onSubmit={onSubmit}
      suggestions={suggestions}
      searchEnabled={value.trim().length >= 2}
      searching={false}
    />
  );
}

describe("PeopleEmailCombobox", () => {
  it("renders app-styled people suggestions and selects one", async () => {
    const user = userEvent.setup();
    render(<Host />);

    const input = screen.getByRole("combobox", { name: "Person's email" });
    await user.type(input, "hu");

    const option = await screen.findByRole("option", {
      name: /Hugo Martensson hugo\.martensson@example\.org/,
    });
    await user.click(option);

    expect(input).toHaveValue("hugo.martensson@example.org");
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("commits a mouse selection before the menu can close", async () => {
    const user = userEvent.setup();
    render(<Host />);

    const input = screen.getByRole("combobox", { name: "Person's email" });
    await user.type(input, "hu");

    const option = await screen.findByRole("option", {
      name: /Hugo Martensson hugo\.martensson@example\.org/,
    });
    fireEvent.pointerDown(option, { pointerType: "mouse", button: 0 });

    expect(input).toHaveValue("hugo.martensson@example.org");
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("allows touch scrolling and only selects on a completed tap", async () => {
    const user = userEvent.setup();
    const suggestions = Array.from({ length: 8 }, (_, index) => ({
      id: String(index),
      name: `Guest ${index}`,
      email: `guest${index}@example.org`,
    }));
    render(<Host suggestions={suggestions} />);
    const input = screen.getByRole("combobox");
    await user.type(input, "gu");
    const first = screen.getByRole("option", { name: /Guest 0/ });
    const last = screen.getByRole("option", { name: /Guest 7/ });
    fireEvent.pointerDown(first, { pointerType: "touch" });
    fireEvent.pointerCancel(first, { pointerType: "touch" });
    expect(input).toHaveValue("gu");
    expect(screen.getByRole("listbox")).toBeVisible();
    await user.pointer({ keys: "[TouchA]", target: last });
    expect(input).toHaveValue("guest7@example.org");
  });

  it("keeps an unmatched address visible without opening an empty list", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Host suggestions={[]} onSubmit={onSubmit} />);
    const input = screen.getByRole("combobox");
    await user.type(input, "unlisted{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByText(/no matching/i)).toBeNull();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.type(input, "@example.com");
    expect(input).toHaveValue("unlisted@example.com");
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  it("selects a highlighted suggestion with Enter without submitting the grant", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Host onSubmit={onSubmit} />);
    const input = screen.getByRole("combobox");
    await user.type(input, "hu{Enter}");
    expect(input).toHaveValue(HUGO.email);
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter", repeat: true });
    expect(onSubmit).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("never substitutes a suggestion on Tab, Escape, or Enter on a complete email", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Host onSubmit={onSubmit} />);
    const input = screen.getByRole("combobox");
    await user.type(input, "hu");
    expect(screen.getByRole("listbox")).toBeVisible();
    await user.tab();
    expect(input).toHaveValue("hu");
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.click(input);
    await user.keyboard("{Escape}");
    expect(input).toHaveValue("hu");
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.keyboard("go@example.com{Enter}");
    expect(input).toHaveValue("hugo@example.com");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("keeps free-form email invite submission on Enter", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Host suggestions={[]} onSubmit={onSubmit} />);

    const input = screen.getByRole("combobox", { name: "Person's email" });
    await user.type(input, "external@example.com{Enter}");

    expect(input).toHaveValue("external@example.com");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
