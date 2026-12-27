/**
 * Every menu of the page: the city, and the model that answers.
 *
 * Why still a <select>: the keyboard, a screen reader, a form and a thumb all know one already, and a list
 * built from <div>s has to learn each of these again. "appearance: base-select" (in style.css) lets us draw
 * it ourselves in Chrome, Edge and Safari 27. Firefox ignores that and opens its own list, with the same words.
 */
import type { ReactNode } from "react";

export type Choice = {
  value: string;
  words: string;
  /** A few quiet words under the name. */
  note?: string;
};

type Props = {
  choices: readonly Choice[];
  value: string;
  onChoose: (value: string) => void;
  /** Leave it out inside a Field, which has a name of its own. */
  label?: string;
  /** For a form, which then sends the value. */
  name?: string;
  icon?: ReactNode;
  /** "quiet" has no outline until it is used, for a menu that lies in something else. */
  quiet?: boolean;
  disabled?: boolean;
};

export function Picker({ choices, value, onChoose, label, name, icon, quiet, disabled }: Props) {
  return (
    <select
      className={quiet ? "menu quiet-menu" : "menu"}
      aria-label={label}
      title={label}
      name={name}
      value={value}
      disabled={disabled}
      onChange={(event) => onChoose(event.target.value)}
    >
      {/* What the closed menu shows: only the name, without the note. */}
      <button type="button">
        {icon}
        <span>{choices.find((choice) => choice.value === value)?.words}</span>
      </button>
      {choices.map((choice) => (
        <option key={choice.value} value={choice.value}>
          <span>{choice.words}</span>
          {choice.note && (
            <small>
              <span className="unseen">, </span>
              {choice.note}
            </small>
          )}
        </option>
      ))}
    </select>
  );
}
