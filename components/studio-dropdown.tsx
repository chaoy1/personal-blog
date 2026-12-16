'use client';
import { useState, useEffect, useRef, useId, type KeyboardEvent } from 'react';
type SelectOption = { value: string; label: string };
export function StudioDropdown({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(
      0,
      options.findIndex((item) => item.value === value),
    ),
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxId = useId();
  const selected = options.find((item) => item.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  function toggle() {
    if (!open)
      setActiveIndex(
        Math.max(
          0,
          options.findIndex((item) => item.value === value),
        ),
      );
    setOpen(!open);
  }

  function commit(nextValue: string) {
    onChange(nextValue);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setActiveIndex(
          Math.max(
            0,
            options.findIndex((item) => item.value === value),
          ),
        );
        setOpen(true);
        return;
      }
      setActiveIndex(
        (prev) => (prev + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length,
      );
    } else if ((event.key === 'Enter' || event.key === ' ') && open) {
      event.preventDefault();
      commit(options[activeIndex].value);
    } else if (event.key === 'Tab' && open) {
      setOpen(false);
    }
  }

  return (
    <div className="studio-dropdown" ref={rootRef} data-open={open ? '' : undefined}>
      <button
        ref={triggerRef}
        type="button"
        className="dropdown-trigger"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        role="combobox"
        aria-activedescendant={open ? listboxId + '-' + activeIndex : undefined}
        onClick={toggle}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="dropdown-label" aria-live="polite">
          {selected.label}
        </span>
        <svg className="dropdown-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M4.5 6.25L8 9.75L11.5 6.25"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open && (
        <ul className="dropdown-menu" id={listboxId} role="listbox" aria-label={label}>
          {options.map((option, index) => {
            const isSelected = option.value === value;
            return (
              <li
                key={option.value}
                id={listboxId + '-' + index}
                role="option"
                aria-selected={isSelected}
                className="dropdown-option"
                data-active={index === activeIndex ? '' : undefined}
                onMouseEnter={() => setActiveIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => commit(option.value)}
              >
                <span>{option.label}</span>
                {isSelected && (
                  <svg className="option-check" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M3.5 8.2L6.5 11.2L12.5 5"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
