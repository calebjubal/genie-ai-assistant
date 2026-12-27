/**
 * The box to write in, the same on the home page and in the chat.
 *
 * One card, as in ChatGPT, Claude and Gemini: the words on top, below them what they depend on (where the food
 * goes, which model answers), and one round button on the right. That button is "Talk" while the box is empty
 * and "Send" once there is something in it, so there is never a dead button and never a row of icons.
 * What a food app needs on top (the cart, the rider, the last moment before an order) lies in the same card.
 */
import type { KeyboardEvent, ReactNode } from "react";
import { Arrow } from "./greeting";
import { Microphone } from "./voice/bar";

const LONGEST = 1000;

type Props = {
  draft: string;
  onDraft: (text: string) => void;
  onSend: () => void;
  /** Left out while the microphone is on: the voice strip has its own "Stop". */
  onTalk?: () => void;
  /** Says what to write now. It changes with what Genie is waiting for. */
  placeholder: string;
  /** Strips above the words, such as the cart. */
  above?: ReactNode;
  /** The quiet menus on the left. */
  tools?: ReactNode;
  big?: boolean;
  disabled?: boolean;
};

export function Composer({ draft, onDraft, onSend, onTalk, placeholder, above, tools, big, disabled }: Props) {
  const empty = !draft.trim();
  const left = LONGEST - draft.length;
  function onKeyDown(event: KeyboardEvent) {
    // isComposing: Enter also picks a word on Hindi and other keyboards.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!disabled) onSend();
  }
  return (
    <div className="write">
      <div className={big ? "composer big" : "composer"}>
        {above}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSend();
          }}
        >
          <textarea
            aria-label="Message to Genie"
            aria-describedby="write-hint"
            rows={big ? 2 : 1}
            maxLength={LONGEST}
            value={draft}
            onChange={(event) => onDraft(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
          />
          <div className="tools">
            {tools}
            {/* The keys keep React from turning one button into the other under a finger that is still down. */}
            {empty && onTalk ? (
              <button
                key="talk"
                type="button"
                className="talk-button"
                aria-label="Talk to Genie"
                disabled={disabled}
                onClick={onTalk}
              >
                <Microphone />
                <span>Talk</span>
              </button>
            ) : (
              <button key="send" className="primary send" aria-label="Send" title="Send" disabled={disabled || empty}>
                <Arrow />
              </button>
            )}
          </div>
        </form>
      </div>
      <p className="hint" id="write-hint">
        {left <= 100 ? (
          <b>{left} characters left</b>
        ) : (
          <>
            Genie orders only after your yes.
            <span className="keys">
              {" "}
              <kbd>Enter</kbd> sends, <kbd>Shift</kbd> <kbd>Enter</kbd> starts a new line.
            </span>
          </>
        )}
      </p>
    </div>
  );
}
