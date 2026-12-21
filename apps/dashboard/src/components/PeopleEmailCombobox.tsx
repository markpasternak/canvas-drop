import { useCombobox } from "downshift";
import { useId, useState } from "react";
import type { PersonSuggestion } from "../lib/api.js";
import { cn } from "../lib/cn.js";
import { inputControl } from "../lib/input-styles.js";

interface PeopleEmailComboboxProps {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  suggestions: PersonSuggestion[];
  searchEnabled: boolean;
  searching: boolean;
  inputClassName?: string;
  descriptionId?: string;
}

// Only a typing cue. The server validates the address and decides admission.
export function hasFullEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

const itemToString = (item: PersonSuggestion | null) => item?.email ?? "";

export function PeopleEmailCombobox({
  label,
  placeholder,
  value,
  onChange,
  onSubmit,
  suggestions,
  searchEnabled,
  searching,
  inputClassName,
  descriptionId,
}: PeopleEmailComboboxProps) {
  const inputId = useId();
  const labelId = useId();
  const [wantsMenu, setWantsMenu] = useState(false);
  const canSearch = searchEnabled && value.trim().length >= 2 && !hasFullEmail(value);
  const items = canSearch && !searching ? suggestions : [];
  const {
    closeMenu,
    getInputProps,
    getItemProps,
    getLabelProps,
    getMenuProps,
    highlightedIndex,
    isOpen,
  } = useCombobox<PersonSuggestion>({
    inputId,
    items,
    isOpen: wantsMenu && items.length > 0,
    onIsOpenChange: ({ isOpen }) => setWantsMenu(isOpen),
    inputValue: value,
    itemToString,
    labelId,
    onInputValueChange: ({ inputValue }) => onChange(inputValue ?? ""),
    onSelectedItemChange: ({ selectedItem }) => {
      if (selectedItem) onChange(selectedItem.email);
    },
    stateReducer: (state, { type, changes }) => {
      switch (type) {
        case useCombobox.stateChangeTypes.InputChange:
          return {
            ...changes,
            highlightedIndex: 0,
            selectedItem: null,
          };
        case useCombobox.stateChangeTypes.InputBlur:
          // Tabbing to Role or Add person must never pick a different recipient.
          return { ...state, isOpen: false, highlightedIndex: -1 };
        case useCombobox.stateChangeTypes.InputClick:
          return { ...changes, isOpen: true };
        default:
          return changes;
      }
    },
  });
  function choosePerson(person: PersonSuggestion) {
    onChange(person.email);
    closeMenu();
  }

  const menuProps = getMenuProps(
    {
      "aria-label": "People suggestions",
      className: cn(
        "absolute top-full left-0 z-30 mt-1 max-h-56 w-full overflow-auto rounded-md border border-border-strong bg-surface-raised p-1 text-sm shadow-[var(--shadow-md)]",
        !isOpen && "hidden",
      ),
      hidden: !isOpen,
    },
    { suppressRefError: true },
  );

  return (
    <div className="relative flex min-w-0 flex-1 flex-col gap-1.5">
      <label {...getLabelProps({ className: "text-sm font-medium text-fg" })} htmlFor={inputId}>
        {label}
      </label>
      <input
        {...getInputProps({
          className: cn(inputControl, "max-sm:text-base", inputClassName),
          placeholder,
          type: "email",
          "aria-describedby": descriptionId,
          "aria-busy": canSearch && searching,
          onFocus: () => setWantsMenu(true),
          onBlur: () => setWantsMenu(false),
          onKeyDown: (event) => {
            if (event.key !== "Enter") return;
            if (event.repeat || event.nativeEvent.isComposing) {
              // Holding Enter to choose someone must not also grant access.
              Object.assign(event, { preventDownshiftDefault: true });
              if (event.repeat) event.preventDefault();
              return;
            }
            event.preventDefault();
            // Downshift handles Enter on a suggestion. Only a complete address
            // can submit, even when a search is still in flight.
            if (hasFullEmail(value)) onSubmit();
          },
        })}
      />
      <ul {...menuProps}>
        {isOpen &&
          items.map((person, index) => (
            <li
              key={person.id}
              {...getItemProps({
                item: person,
                index,
                className: cn(
                  "cursor-pointer rounded px-3 py-2 [overflow-wrap:anywhere]",
                  highlightedIndex === index ? "bg-accent-subtle text-accent-strong" : "text-fg",
                ),
                onPointerDown: (event) => {
                  // A touch or pen may be starting a scroll. Let click handle a tap.
                  if (event.pointerType !== "mouse" || event.button !== 0) return;
                  event.preventDefault();
                  choosePerson(person);
                },
              })}
            >
              <div className="font-medium">{person.name}</div>
              <div className="text-xs text-muted">{person.email}</div>
            </li>
          ))}
      </ul>
    </div>
  );
}
