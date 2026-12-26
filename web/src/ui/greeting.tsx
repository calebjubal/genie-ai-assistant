/**
 * How a chat with Genie begins, on the home page and in an empty chat: Genie speaks first, and a few
 * answers are ready to press. The pictures are single drawings from the background (doodle.svg).
 */
import type { ReactNode } from "react";

export type Idea = readonly [doodle: string, text: string];

export const Doodle = ({ name }: { name: string }) => <svg className="doodle" viewBox="0 0 48 48" aria-hidden><use href={`/doodle.svg#${name}`} /></svg>;

/** What people eat at this hour. Each one gives Genie something to search for. */
export function ideasAt(hour: number): readonly Idea[] {
  if (hour >= 5 && hour < 11) return [["dosa", "A crisp dosa for breakfast"], ["idli", "Idli that arrives fast"], ["egg", "Something with eggs"], ["leaf", "A light start under ₹200"]];
  if (hour >= 11 && hour < 16) return [["biryani", "Biryani for two"], ["leaf", "A healthy bowl under ₹300"], ["tikka", "Paneer tikka for lunch"], ["chilli", "Something spicy under ₹300"]];
  if (hour >= 16 && hour < 19) return [["samosa", "Samosas for the office"], ["burger", "A burger that arrives fast"], ["donut", "Something sweet under ₹200"], ["chilli", "Spicy street food"]];
  return [["biryani", "Biryani for two"], ["noodles", "Noodles under ₹300"], ["idli", "A light dinner that arrives fast"], ["cone", "A dessert for tonight"]];
}

export const greetingAt = (hour: number) => (hour >= 5 && hour < 12 ? "Good morning" : hour >= 12 && hour < 17 ? "Good afternoon" : "Good evening");

/** Genie's first words, as a message like all the others. */
export const FirstWords = ({ children }: { children: ReactNode }) => <div className="first-words"><img src="/map/lamp.svg" alt="" /><p className="text">{children}</p></div>;

export const Ideas = ({ ideas, busy, onChoose }: { ideas: readonly Idea[]; busy?: boolean; onChoose: (text: string) => void }) => (
  <div className="ideas">{ideas.map(([doodle, text]) => <button key={text} type="button" disabled={busy} onClick={() => onChoose(text)}><Doodle name={doodle} /><span>{text}</span></button>)}</div>
);

export const Arrow = () => <svg className="icon" viewBox="0 0 24 24" aria-hidden><path d="M12 19.5v-15M5.5 11 12 4.5l6.5 6.5" /></svg>;
